package io.github.mithraldream22.directorprime;

// Folders the user picks with Android's own folder picker (Storage Access Framework), so Director Prime can
// read an Inbox and write Exports in ordinary folders (Movies/…, a synced folder…) without broad storage rights.
// Folders are passed around as document URIs (content://…/tree/…/document/…).

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "FolderAccess")
public class FolderAccessPlugin extends Plugin {

    private static final int FP_CHUNK = 65536;

    private ContentResolver cr() { return getContext().getContentResolver(); }

    // ------------------------------------------------------------------ pick a folder

    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("canceled");
            return;
        }
        Uri tree = result.getData().getData();
        try {
            cr().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception e) { /* some providers grant without persisting */ }
        Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        JSObject r = new JSObject();
        r.put("uri", doc.toString());
        r.put("name", nameOf(doc));
        call.resolve(r);
    }

    /** Whether a folder picked earlier can still be read. */
    @PluginMethod
    public void check(PluginCall call) {
        JSObject r = new JSObject();
        try {
            Uri doc = Uri.parse(call.getString("uri"));
            r.put("ok", nameOf(doc) != null);
        } catch (Exception e) { r.put("ok", false); }
        call.resolve(r);
    }

    // ------------------------------------------------------------------ folders and files

    /** A sub-folder by name, created if missing. */
    @PluginMethod
    public void ensureDir(PluginCall call) {
        try {
            Uri dir = Uri.parse(call.getString("uri"));
            String name = call.getString("name");
            Uri found = findChild(dir, name, true);
            if (found == null) found = DocumentsContract.createDocument(cr(), dir, DocumentsContract.Document.MIME_TYPE_DIR, name);
            if (found == null) { call.reject("could not create " + name); return; }
            JSObject r = new JSObject();
            r.put("uri", found.toString());
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    /** Media files in a folder (sub-folders too, unless recursive is false). Skips the folder given as skip. */
    @PluginMethod
    public void list(PluginCall call) {
        Uri dir = Uri.parse(call.getString("uri"));
        boolean recursive = call.getBoolean("recursive", true);
        String skip = call.getString("skip", "");
        JSArray out = new JSArray();
        try { walk(dir, "", recursive, skip, out, 0); } catch (Exception e) { call.reject(e.getMessage(), e); return; }
        JSObject r = new JSObject();
        r.put("files", out);
        call.resolve(r);
    }

    private void walk(Uri dir, String rel, boolean recursive, String skip, JSArray out, int depth) {
        String docId = DocumentsContract.getDocumentId(dir);
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(dir, docId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED };
        try (Cursor c = cr().query(children, cols, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String id = c.getString(0), name = c.getString(1), mime = c.getString(2);
                if (name == null || name.startsWith(".")) continue;
                Uri u = DocumentsContract.buildDocumentUriUsingTree(dir, id);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (recursive && depth < 8 && !u.toString().equals(skip)) walk(u, rel.isEmpty() ? name : rel + "/" + name, true, skip, out, depth + 1);
                    continue;
                }
                if (!isMedia(name)) continue;
                JSObject f = new JSObject();
                f.put("uri", u.toString());
                f.put("name", name);
                f.put("rel", rel);
                f.put("mime", mime);
                f.put("size", c.isNull(3) ? 0 : c.getLong(3));
                f.put("mtime", c.isNull(4) ? 0 : c.getLong(4));
                out.put(f);
            }
        }
    }

    private static boolean isMedia(String name) {
        return name.toLowerCase().matches(".*\\.(png|jpe?g|webp|bmp|avif|gif|mp4|m4v|webm|mov|mkv)$");
    }

    private Uri findChild(Uri dir, String name, boolean wantDir) {
        String docId = DocumentsContract.getDocumentId(dir);
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(dir, docId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE };
        try (Cursor c = cr().query(children, cols, null, null, null)) {
            if (c == null) return null;
            while (c.moveToNext()) {
                boolean isDir = DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(2));
                if (name.equals(c.getString(1)) && isDir == wantDir) return DocumentsContract.buildDocumentUriUsingTree(dir, c.getString(0));
            }
        }
        return null;
    }

    private Set<String> childNames(Uri dir) {
        Set<String> names = new HashSet<>();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(dir, DocumentsContract.getDocumentId(dir));
        try (Cursor c = cr().query(children, new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            if (c != null) while (c.moveToNext()) names.add(c.getString(0));
        }
        return names;
    }

    private String nameOf(Uri doc) {
        try (Cursor c = cr().query(doc, new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception e) { return null; }
        return null;
    }

    // ------------------------------------------------------------------ fingerprint (same recipe as the desktop app)

    @PluginMethod
    public void fingerprint(PluginCall call) {
        Uri u = Uri.parse(call.getString("uri"));
        try (ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "r");
             FileInputStream in = new FileInputStream(pfd.getFileDescriptor())) {
            FileChannel ch = in.getChannel();
            long size = pfd.getStatSize();
            if (size < 0) size = ch.size();
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            md.update((size + ":").getBytes(StandardCharsets.UTF_8));
            md.update(readAt(ch, 0, (int) Math.min(FP_CHUNK, size)));
            if (size > FP_CHUNK) {
                int n = (int) Math.min(FP_CHUNK, size - FP_CHUNK);
                md.update(readAt(ch, size - n, n));
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : md.digest()) hex.append(String.format("%02x", b));
            JSObject r = new JSObject();
            r.put("fp", hex.substring(0, 20));
            r.put("size", size);
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    private static byte[] readAt(FileChannel ch, long pos, int n) throws Exception {
        ByteBuffer buf = ByteBuffer.allocate(n);
        while (buf.hasRemaining()) {
            int got = ch.read(buf, pos + buf.position());
            if (got < 0) break;
        }
        return buf.array();
    }

    // ------------------------------------------------------------------ reading and writing

    @PluginMethod
    public void readText(PluginCall call) {
        try {
            Uri dir = Uri.parse(call.getString("uri"));
            Uri f = findChild(dir, call.getString("name"), false);
            JSObject r = new JSObject();
            if (f == null) { r.put("text", null); call.resolve(r); return; }
            try (InputStream in = cr().openInputStream(f)) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] b = new byte[65536];
                int n;
                while ((n = in.read(b)) > 0) bo.write(b, 0, n);
                r.put("text", bo.toString("UTF-8"));
            }
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        try {
            Uri dir = Uri.parse(call.getString("uri"));
            String name = call.getString("name");
            Uri f = findChild(dir, name, false);
            if (f == null) f = DocumentsContract.createDocument(cr(), dir, "application/json", name);
            try (OutputStream out = cr().openOutputStream(f, "wt")) {
                out.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            }
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    /** Copies a file from the app's own storage (an absolute path) into a picked folder under a free name. */
    @PluginMethod
    public void copyIn(PluginCall call) {
        try {
            Uri dir = Uri.parse(call.getString("uri"));
            String name = call.getString("name"), mime = call.getString("mime", "application/octet-stream");
            String path = call.getString("path");
            if (path.startsWith("file://")) path = Uri.parse(path).getPath();
            Set<String> taken = childNames(dir);
            String finalName = name;
            int dot = name.lastIndexOf('.');
            String base = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
            for (int i = 2; taken.contains(finalName); i++) finalName = base + " (" + i + ")" + ext;
            Uri f = DocumentsContract.createDocument(cr(), dir, mime, finalName);
            if (f == null) { call.reject("could not create " + finalName); return; }
            File src = new File(path);
            try (InputStream in = new FileInputStream(src); OutputStream out = cr().openOutputStream(f, "w")) {
                byte[] b = new byte[262144];
                int n;
                while ((n = in.read(b)) > 0) out.write(b, 0, n);
            }
            JSObject r = new JSObject();
            r.put("uri", f.toString());
            r.put("name", nameOf(f) != null ? nameOf(f) : finalName);
            r.put("size", src.length());
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    /** Copies a picked file into the app's cache (for video playback with seeking). Returns the absolute path. */
    @PluginMethod
    public void toCache(PluginCall call) {
        try {
            Uri u = Uri.parse(call.getString("uri"));
            String name = call.getString("name").replaceAll("[^A-Za-z0-9._-]", "_");
            File dir = new File(getContext().getCacheDir(), "media");
            dir.mkdirs();
            File target = new File(dir, name);
            if (!target.exists()) {
                File tmp = new File(dir, name + ".part");
                try (InputStream in = cr().openInputStream(u); OutputStream out = new java.io.FileOutputStream(tmp)) {
                    byte[] b = new byte[262144];
                    int n;
                    while ((n = in.read(b)) > 0) out.write(b, 0, n);
                }
                if (!tmp.renameTo(target)) throw new Exception("could not cache " + name);
            }
            JSObject r = new JSObject();
            r.put("path", target.getAbsolutePath());
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    @PluginMethod
    public void delete(PluginCall call) {
        try {
            boolean ok = DocumentsContract.deleteDocument(cr(), Uri.parse(call.getString("uri")));
            JSObject r = new JSObject();
            r.put("ok", ok);
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage(), e); }
    }

    // ------------------------------------------------------------------ thumbnails (JPEG, base64)

    @PluginMethod
    public void thumb(PluginCall call) {
        Uri u = Uri.parse(call.getString("uri"));
        int size = call.getInt("size", 320);
        String kind = call.getString("kind", "image");
        getBridge().execute(() -> {
            Bitmap bm = null;
            try {
                if ("video".equals(kind)) {
                    MediaMetadataRetriever mr = new MediaMetadataRetriever();
                    try {
                        mr.setDataSource(getContext(), u);
                        String d = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                        long dur = d == null ? 0 : Long.parseLong(d);
                        bm = mr.getFrameAtTime(dur * 100, MediaMetadataRetriever.OPTION_CLOSEST_SYNC); // 10% in (µs)
                    } finally { try { mr.release(); } catch (Exception ignored) { } }
                } else {
                    BitmapFactory.Options o = new BitmapFactory.Options();
                    o.inJustDecodeBounds = true;
                    try (InputStream in = cr().openInputStream(u)) { BitmapFactory.decodeStream(in, null, o); }
                    int s = 1;
                    while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= size) s *= 2;
                    BitmapFactory.Options o2 = new BitmapFactory.Options();
                    o2.inSampleSize = s;
                    try (InputStream in = cr().openInputStream(u)) { bm = BitmapFactory.decodeStream(in, null, o2); }
                }
                if (bm == null) { call.reject("no thumbnail"); return; }
                float k = (float) size / Math.max(bm.getWidth(), bm.getHeight());
                if (k < 1) bm = Bitmap.createScaledBitmap(bm, Math.max(1, Math.round(bm.getWidth() * k)), Math.max(1, Math.round(bm.getHeight() * k)), true);
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                bm.compress(Bitmap.CompressFormat.JPEG, 82, bo);
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP));
                r.put("w", bm.getWidth());
                r.put("h", bm.getHeight());
                call.resolve(r);
            } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), e); }
        });
    }

    // ------------------------------------------------------------------ sharing a link into the app ("Share → Director Prime")

    private String pendingShare = null;

    @Override
    public void load() { readShare(getActivity().getIntent()); }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (readShare(intent)) {
            JSObject o = new JSObject();
            o.put("text", pendingShare);
            notifyListeners("shared", o, true);
        }
    }

    private boolean readShare(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return false;
        String t = i.getStringExtra(Intent.EXTRA_TEXT);
        if (t == null) return false;
        pendingShare = t;
        i.setAction(Intent.ACTION_MAIN); // handle it once
        return true;
    }

    @PluginMethod
    public void takeShared(PluginCall call) {
        JSObject r = new JSObject();
        r.put("text", pendingShare);
        pendingShare = null;
        call.resolve(r);
    }

    // ------------------------------------------------------------------ web requests without the browser's CORS rules

    private static final String UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 DirectorPrime";

    private HttpURLConnection open(String url, JSObject headers) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        c.setRequestProperty("User-Agent", UA);
        if (headers != null) for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, headers.getString(k)); }
        // follow redirects across http/https too
        for (int hop = 0; hop < 5; hop++) {
            int code = c.getResponseCode();
            if (code < 300 || code >= 400) return c;
            String loc = c.getHeaderField("Location");
            c.disconnect();
            if (loc == null) break;
            c = (HttpURLConnection) new URL(new URL(url), loc).openConnection();
            c.setRequestProperty("User-Agent", UA);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
        }
        return c;
    }

    /** GET a text resource (JSON APIs). Returns {status, text}. */
    @PluginMethod
    public void getText(PluginCall call) {
        String url = call.getString("url");
        JSObject headers = call.getObject("headers", null);
        getBridge().execute(() -> {
            HttpURLConnection c = null;
            try {
                c = open(url, headers);
                int code = c.getResponseCode();
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                if (in != null) { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) > 0) bo.write(b, 0, n); in.close(); }
                JSObject r = new JSObject();
                r.put("status", code);
                r.put("text", bo.toString("UTF-8"));
                call.resolve(r);
            } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), e); }
            finally { if (c != null) c.disconnect(); }
        });
    }

    private final ConcurrentHashMap<String, Boolean> cancelled = new ConcurrentHashMap<>();

    /** Downloads a file into the app's cache, reporting "dlprogress" {id, loaded, total}. Returns {path, size, mime}. */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url"), id = call.getString("id", "dl");
        String name = call.getString("name", "download").replaceAll("[^A-Za-z0-9._ -]", "_");
        JSObject headers = call.getObject("headers", null);
        cancelled.remove(id);
        getBridge().execute(() -> {
            HttpURLConnection c = null;
            File dir = new File(getContext().getCacheDir(), "dl");
            dir.mkdirs();
            File target = new File(dir, System.currentTimeMillis() + "-" + name);
            try {
                c = open(url, headers);
                int code = c.getResponseCode();
                if (code >= 400) { call.reject("The server answered " + code); return; }
                long total = c.getContentLengthLong(), loaded = 0, lastSent = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = new java.io.FileOutputStream(target)) {
                    byte[] b = new byte[262144];
                    int n;
                    while ((n = in.read(b)) > 0) {
                        if (Boolean.TRUE.equals(cancelled.get(id))) throw new Exception("Cancelled.");
                        out.write(b, 0, n);
                        loaded += n;
                        if (loaded - lastSent > 262144) {
                            lastSent = loaded;
                            JSObject p = new JSObject();
                            p.put("id", id); p.put("loaded", loaded); p.put("total", total);
                            notifyListeners("dlprogress", p);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("path", target.getAbsolutePath());
                r.put("size", target.length());
                r.put("mime", c.getContentType());
                call.resolve(r);
            } catch (Exception e) {
                target.delete();
                call.reject(String.valueOf(e.getMessage()), e);
            } finally { if (c != null) c.disconnect(); cancelled.remove(id); }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelled.put(call.getString("id", "dl"), true);
        call.resolve();
    }

    /** Deletes a file in the app's own storage (after it was copied where it belongs). */
    @PluginMethod
    public void deleteLocal(PluginCall call) {
        String path = call.getString("path", "");
        if (path.startsWith(getContext().getCacheDir().getAbsolutePath())) new File(path).delete();
        call.resolve();
    }
}
