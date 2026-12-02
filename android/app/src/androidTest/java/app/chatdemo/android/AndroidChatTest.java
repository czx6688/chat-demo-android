package app.chatdemo.android;

import static org.junit.Assert.*;
import android.app.Instrumentation;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Scanner;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Run on a fresh disposable API 35 AVD using Android's English DocumentsUI. */
@RunWith(AndroidJUnit4.class)
public class AndroidChatTest {
    private final Instrumentation inst = InstrumentationRegistry.getInstrumentation();
    private ActivityScenario<MainActivity> scenario;

    private String js(String expr) throws Exception {
        ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
        scenario.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(expr, result::offer));
        String value = result.poll(4, TimeUnit.SECONDS);
        assertNotNull("WebView did not answer", value);
        return value;
    }

    private void until(String expr) throws Exception {
        long end = SystemClock.elapsedRealtime() + 15000;
        while (SystemClock.elapsedRealtime() < end) {
            if ("true".equals(js("Boolean(" + expr + ")"))) return;
            SystemClock.sleep(100);
        }
        fail("Timed out: " + expr + " / UI: " + js("document.body.innerText.slice(-900)"));
    }

    private void tap(String label) throws Exception {
        String selector = "[aria-label=\"" + label + "\"]";
        String el = "document.querySelector(" + JSONObject.quote(selector) + ")";
        tapElement(el);
    }

    private void tapElement(String el) throws Exception {
        until(el);
        JSONArray xy = new JSONArray(js("(()=>{const e=" + el + ";e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();" +
            "return [(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]})()"));
        int[] origin = new int[2];
        scenario.onActivity(a -> a.getBridge().getWebView().getLocationOnScreen(origin));
        float x = (float)xy.getDouble(0) + origin[0], y = (float)xy.getDouble(1) + origin[1];
        long t = SystemClock.uptimeMillis();
        for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
            MotionEvent event = MotionEvent.obtain(t, SystemClock.uptimeMillis(), action, x, y, 0);
            event.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
            inst.sendPointerSync(event);
            event.recycle();
        }
    }

    private void editorButton(String label) throws Exception {
        tapElement("[...document.querySelectorAll('dialog[open] button')].find(e=>!e.disabled && e.textContent.trim()==="
            + JSONObject.quote(label) + ")");
    }

    private void dragOnPhoto(double x, double y, double endX, double endY) throws Exception {
        JSONArray bounds = new JSONArray(js("(()=>{const r=document.querySelector('dialog[open] canvas[aria-label]').getBoundingClientRect();"
            + "return [r.left*devicePixelRatio,r.top*devicePixelRatio,r.width*devicePixelRatio,r.height*devicePixelRatio]})()"));
        int[] origin = new int[2];
        scenario.onActivity(a -> a.getBridge().getWebView().getLocationOnScreen(origin));
        double left = origin[0] + bounds.getDouble(0), top = origin[1] + bounds.getDouble(1);
        double width = bounds.getDouble(2), height = bounds.getDouble(3);
        try (InputStream completed = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
            inst.getUiAutomation().executeShellCommand("input swipe "
                + Math.round(left + width*x) + " " + Math.round(top + height*y) + " "
                + Math.round(left + width*endX) + " " + Math.round(top + height*endY) + " 400"))) {
            while (completed.read() != -1) { }
        }
    }

    private void returnPhotoToPicker(String selector, String fileName) throws Exception {
        js("(()=>{const canvas=document.createElement('canvas');canvas.width=24;canvas.height=12;"
            + "canvas.toBlob(blob=>{const item=new DataTransfer();item.items.add(new File([blob],"
            + JSONObject.quote(fileName) + ",{type:'image/png'}));const input=document.querySelector("
            + JSONObject.quote(selector) + ");input.files=item.files;input.dispatchEvent(new Event('change',{bubbles:true}));});})()");
        until("document.querySelector('dialog[open] fieldset:not([disabled])')");
    }

    private String tree(AccessibilityNodeInfo node) {
        if (node == null) return "";
        StringBuilder text = new StringBuilder();
        if (node.getText() != null) text.append(node.getText()).append(" ");
        if (node.getContentDescription() != null) text.append(node.getContentDescription()).append(" ");
        for (int i = 0; i < node.getChildCount(); i++) text.append(tree(node.getChild(i)));
        return text.toString();
    }

    private void finishChoice() {
        long end = SystemClock.elapsedRealtime() + 5000;
        while (SystemClock.elapsedRealtime() < end) {
            AccessibilityNodeInfo root = inst.getUiAutomation().getRootInActiveWindow();
            if (root != null) {
                if (String.valueOf(root.getPackageName()).equals("app.chatdemo.android")) return;
                for (String text : new String[]{"Open","Select","Done"}) {
                    for (AccessibilityNodeInfo n : root.findAccessibilityNodeInfosByText(text)) {
                        if ((text.equalsIgnoreCase(String.valueOf(n.getText())) || text.equalsIgnoreCase(String.valueOf(n.getContentDescription()))) && n.isEnabled() && n.isClickable()) {
                            n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                        }
                    }
                }
            }
            SystemClock.sleep(150);
        }
        fail("Picker UI: " + tree(inst.getUiAutomation().getRootInActiveWindow()));
    }

    private void choose(String filename) {
        long end = SystemClock.elapsedRealtime() + 15000;
        while (SystemClock.elapsedRealtime() < end) {
            AccessibilityNodeInfo root = inst.getUiAutomation().getRootInActiveWindow();
            if (root != null && String.valueOf(root.getPackageName()).contains("documentsui")) {
                List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(filename);
                for (AccessibilityNodeInfo node : nodes) {
                    if (!filename.contentEquals(node.getText() == null ? "" : node.getText())) continue;
                    android.graphics.Rect rect = new android.graphics.Rect();
                    node.getBoundsInScreen(rect);
                    // A new DocumentsUI window animates into position. Hold the row
                    // after the animation, then confirm the native multi-selection.
                    SystemClock.sleep(900);
                    node.refresh();
                    node.getBoundsInScreen(rect);
                    int x = rect.centerX(), y = rect.centerY();
                    inst.getUiAutomation().executeShellCommand("input swipe " + x + " " + y + " " + x + " " + y + " 750");
                    SystemClock.sleep(1000);
                    return;
                }
            }
            SystemClock.sleep(200);
        }
        fail("System document picker did not show the test file");
    }

    @Test public void coarsePermissionAndCache() throws Exception {
        Context context=inst.getTargetContext();
        android.content.SharedPreferences prefs=context.getSharedPreferences("coarse-city",0);
        assertTrue("Requires a disposable city cache", prefs.getAll().isEmpty());
        try (ActivityScenario<MainActivity> session=ActivityScenario.launch(MainActivity.class)) {
            scenario=session;
            until("document.querySelector('textarea')");
            js("window.Capacitor.Plugins.CityLocation.lookup().then(v=>window.beforeCity=v)");
            until("window.beforeCity");
            assertEquals("{}",js("window.beforeCity"));
            inst.getUiAutomation().grantRuntimePermission(context.getPackageName(), "android.permission.ACCESS_COARSE_LOCATION");
            prefs.edit().putString("country","Test Country").putString("city","Test City")
                .putLong("observed",System.currentTimeMillis()).commit();
            js("window.Capacitor.Plugins.CityLocation.lookup().then(v=>window.afterCity=v)");
            until("window.afterCity?.city==='Test City' && Object.keys(afterCity).sort().join(',')==='city,country,observed'");
            prefs.edit().putLong("observed",System.currentTimeMillis()-7*3600000L).commit();
            js("window.Capacitor.Plugins.CityLocation.lookup().then(v=>window.expired=v)");
            until("window.expired && window.expired.city!=='Test City'");
            js("window.Capacitor.Plugins.CityLocation.forget().then(()=>window.forgotCity=true)");
            until("window.forgotCity");
            assertTrue(prefs.getAll().isEmpty());
        } finally { prefs.edit().clear().commit(); }
    }

    @Test public void androidChatRoundTrip() throws Exception {
        Context context = inst.getTargetContext();
        String token = java.util.UUID.randomUUID().toString();
        String imageName = "probe-" + token.substring(0,8) + ".png";
        String name = "private-chat-" + token.substring(0,8) + ".txt";
        ContentValues fields = new ContentValues();
        fields.put(MediaStore.Downloads.DISPLAY_NAME, name);
        fields.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
        Uri uri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, fields);
        assertNotNull(uri);
        try (OutputStream out = context.getContentResolver().openOutputStream(uri)) {
            out.write("Attachment test".getBytes(StandardCharsets.UTF_8));
        }
        fields.put(MediaStore.Downloads.DISPLAY_NAME, imageName);
        fields.put(MediaStore.Downloads.MIME_TYPE, "image/png");
        Uri imageUri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, fields);
        assertNotNull(imageUri);
        try (OutputStream out = context.getContentResolver().openOutputStream(imageUri)) {
            android.graphics.Bitmap bitmap = android.graphics.Bitmap.createBitmap(96, 64, android.graphics.Bitmap.Config.ARGB_8888);
            for (int y = 0; y < 64; y++) {
                for (int x = 0; x < 96; x++) {
                    bitmap.setPixel(x, y, android.graphics.Color.rgb(x * 2, y * 3, (x + y) % 2 * 255));
                }
            }
            assertTrue(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out));
        }
        try (ActivityScenario<MainActivity> session = ActivityScenario.launch(MainActivity.class)) {
            scenario = session;
            until("document.querySelector('textarea')");
            assertEquals("\"Chat Demo\"", js("document.title"));
            // Refuse to touch an existing credential. Tests belong on a disposable AVD.
            if (context.getSharedPreferences("credential", 0).contains("sealed")) {
                assertEquals("true", InstrumentationRegistry.getArguments().getString("reuseFixture"));
                until("document.querySelector('textarea')");
            } else {
                assertFalse(context.getSharedPreferences("credential", 0).contains("sealed"));
                js("localStorage.setItem('chat-demo:locale','en-US');localStorage.setItem('chat-demo:api-key'," +
                    JSONObject.quote(token) + ");location.reload()");
                until("document.querySelector('[aria-label=\"Voice input\"]') && !localStorage.getItem('chat-demo:api-key') && !document.querySelector('input[type=password]')");
                String sealed = context.getSharedPreferences("credential", 0).getString("sealed", "");
                assertTrue(!sealed.isEmpty() && !sealed.contains(token));
                js("window.Capacitor.Plugins.PrivateDevice.readKey().then(r=>window.testKeyMatches=r.value===" + JSONObject.quote(token) + ")");
                until("window.testKeyMatches");
            }
            try (InputStream in = inst.getContext().getAssets().open("transport.js");
                 Scanner scanner = new Scanner(in, "UTF-8").useDelimiter("\\A")) {
                js(scanner.next());
            }
            returnPhotoToPicker("input[type=file][capture]", "fixture-camera.png");
            editorButton("Rotate");
            editorButton("Rotate right");
            until("document.querySelector('dialog[open] canvas[aria-label]').width===12");
            inst.getUiAutomation().executeShellCommand("input keyevent KEYCODE_BACK").close();
            until("!document.querySelector('dialog[open]') && document.querySelector('img[alt=\"fixture-camera.png\"]')?.naturalWidth===24");
            tapElement("document.querySelector('img[alt=\"fixture-camera.png\"]').closest('a').parentElement.querySelector('[aria-label=Delete]')");
            returnPhotoToPicker("input[type=file][accept='image/*'][multiple]", "fixture-album.png");
            editorButton("Done");
            tapElement("document.querySelector('img[alt=\"fixture-album.png\"]').closest('a').parentElement.querySelector('[aria-label=Delete]')");
            tap("Upload files");
            tapElement("[...document.querySelectorAll('button,[role=menuitem]')].find(e=>e.textContent.trim()==='Choose file')");
            choose(name);
            SystemClock.sleep(500);
            finishChoice();
            until("document.body.innerText.includes(" + JSONObject.quote(name) + ")");
            tap("Upload files");
            tapElement("[...document.querySelectorAll('button,[role=menuitem]')].find(e=>e.textContent.trim()==='Choose file')");
            choose(imageName);
            SystemClock.sleep(500);
            finishChoice();
            until("document.querySelector('img[alt=" + JSONObject.quote(imageName) + "]')?.naturalWidth===96");
            tap("Edit photo");
            until("document.querySelector('dialog[open] fieldset:not([disabled])')");
            dragOnPhoto(.125, .125, .875, .875);
            editorButton("Apply crop");
            String cropped = js("document.querySelector('dialog[open] canvas[aria-label]').width");
            int width = Integer.parseInt(cropped);
            assertTrue("The crop removed image pixels", width < 96 && width > 62);
            editorButton("Rotate");
            editorButton("Rotate right");
            until("document.querySelector('dialog[open] canvas[aria-label]').height===" + width);
            editorButton("Undo");
            until("document.querySelector('dialog[open] canvas[aria-label]').width===" + width);
            editorButton("Redo");
            until("document.querySelector('dialog[open] canvas[aria-label]').height===" + width);
            for (String tool : new String[]{"Mosaic", "Draw"}) {
                editorButton(tool);
                js("window.photoBeforeEdit=document.querySelector('dialog[open] canvas[aria-label]').toDataURL()");
                dragOnPhoto(.3, .35, .72, .64);
                until("document.querySelector('dialog[open] canvas[aria-label]').toDataURL()!==window.photoBeforeEdit");
            }
            editorButton("Text");
            js("(()=>{const text=document.querySelector('dialog[open] input[aria-label=Text]');"
                + "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(text,'Fixture');"
                + "text.dispatchEvent(new Event('input',{bubbles:true}));"
                + "window.photoBeforeEdit=document.querySelector('dialog[open] canvas[aria-label]').toDataURL();})()");
            editorButton("Add text");
            until("document.querySelector('dialog[open] canvas[aria-label]').toDataURL()!==window.photoBeforeEdit");
            editorButton("Done");
            until("!document.querySelector('dialog[open]') && document.querySelector('img[alt="
                + JSONObject.quote(imageName) + "]')?.naturalHeight===" + width);
            assertEquals("0",js("probe.uploads"));
            inst.getUiAutomation().grantRuntimePermission(context.getPackageName(), "android.permission.RECORD_AUDIO");
            tap("Voice input");
            until("document.querySelector('[aria-label=\"Stop recording and transcribe\"]')");
            SystemClock.sleep(3000);
            tap("Stop recording and transcribe");
            until("probe.samples>0 && document.querySelector('textarea').value.includes('Device recording')");
            tapElement("document.querySelector('textarea')");
            until("document.activeElement.tagName==='TEXTAREA'");
            long imeEnd = SystemClock.elapsedRealtime() + 5000;
            boolean[] visible = {false};
            while (!visible[0] && SystemClock.elapsedRealtime() < imeEnd) {
                session.onActivity(a -> visible[0] = a.getWindow().getDecorView().getRootWindowInsets()
                    .isVisible(android.view.WindowInsets.Type.ime()));
                SystemClock.sleep(100);
            }
            assertTrue("System keyboard is visible", visible[0]);
            until("document.querySelector('[aria-label=Send]').getBoundingClientRect().bottom <= visualViewport.height+1");
            tap("Send");
            until("document.body.innerText.includes('First chunk') && !document.body.innerText.includes('second chunk')");
            until("document.body.innerText.includes('First chunk second chunk')");
            assertEquals("true", js("probe.safetyLevel==='high' && probe.minuteContext"));
            assertEquals("true", js("probe.uploadedPhoto?.height===" + width + " && probe.uploadedPhoto?.width<64"));
            assertEquals("true",js("probe.sent && probe.uploads===2 && probe.names.includes(" + JSONObject.quote(name) + ") && probe.names.includes(" + JSONObject.quote(imageName) + ")"));
            until("document.querySelector('pre') && document.documentElement.scrollWidth<=innerWidth+1");
            until("[...document.querySelectorAll('main *')].some(e=>['auto','scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight>e.clientHeight+500)");
            tap("Read aloud");
            until("probe.played>0");
            js("location.reload()");
            until("!window.probe && document.querySelector('textarea') && !document.querySelector('input[type=password]')");
            js("(()=>{const r=indexedDB.open('chat-demo');r.onsuccess=()=>{const db=r.result;const tx=db.transaction(['files','sessions']);" +
                "tx.objectStore('files').getAll().onsuccess=e=>window.savedFile=e.target.result.some(f=>f.blob.size===15);" +
                "tx.objectStore('sessions').getAll().onsuccess=e=>window.savedChat=JSON.stringify(e.target.result).includes('First chunk second chunk');tx.oncomplete=()=>db.close()}})()");
            until("window.savedFile && window.savedChat");
            js("(()=>{let r=indexedDB.open('chat-demo');r.onsuccess=()=>{let db=r.result;db.transaction('sessions').objectStore('sessions').getAll().onsuccess=e=>{let json=JSON.stringify(e.target.result);window.contextPrivate=!/fixture-clock|get_device_context|local_time|latestReminder/.test(json);db.close()}}})()");
            until("window.contextPrivate");
            tap("Open sidebar");
            for (String label : new String[]{"Settings", "Data", "Download"}) {
                String control = "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===" + JSONObject.quote(label) + ")";
                until(control);
                js(control + ".click()");
            }
            long end = SystemClock.elapsedRealtime() + 10000;
            boolean saved = false;
            while (!saved && SystemClock.elapsedRealtime() < end) {
                AccessibilityNodeInfo root = inst.getUiAutomation().getRootInActiveWindow();
                if (root != null && String.valueOf(root.getPackageName()).contains("documentsui")) {
                    for (AccessibilityNodeInfo n : root.findAccessibilityNodeInfosByText("Save")) {
                        if (n.isClickable() && n.isEnabled() && "save".equalsIgnoreCase(String.valueOf(n.getText()))) {
                            saved = n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                            break;
                        }
                    }
                }
                SystemClock.sleep(200);
            }
            assertTrue("System save dialog confirmed", saved);
            until("[...document.querySelectorAll('button')].some(b=>b.innerText==='Download' && !b.disabled)");
            assertFalse(js("document.body.innerText").contains("Export failed"));
        } finally {
            context.getContentResolver().delete(uri, null, null);
            context.getContentResolver().delete(imageUri, null, null);
        }
    }
}
