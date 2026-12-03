package com.cabina;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognizerIntent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;

/** Pantalla de inicio de la tablet: busca el agente en la red, se empareja y muestra la interfaz. */
public class MainActivity extends Activity {
    static final int PORT = 47800, DISCOVERY = 47801, DICTADO = 7;

    WebView web;
    SharedPreferences prefs;
    final Handler ui = new Handler(Looper.getMainLooper());
    boolean searching = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // brillo al máximo mientras Cabina está abierta (la pantalla de esta tablet es oscura)
        WindowManager.LayoutParams lp = getWindow().getAttributes();
        lp.screenBrightness = 1f;
        getWindow().setAttributes(lp);
        prefs = getSharedPreferences("cabina", MODE_PRIVATE);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // sonido de los avisos
        web.setBackgroundColor(0xFF07080A);
        web.addJavascriptInterface(new Bridge(), "Cabina");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, int code, String desc, String url) {
                if (url != null && url.startsWith("http")) retryLater();
            }
        });
        setContentView(web);
        search();
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    @Override
    public void onBackPressed() { /* es la pantalla de inicio: no hay atrás */ }

    void search() {
        if (searching) return;
        searching = true;
        show("Buscando la PC…");
        new Thread(new Runnable() {
            public void run() {
                String host = discover();
                String token = prefs.getString("token", null);
                if (host != null && token == null) token = pair(host);
                searching = false;
                if (host == null || token == null) { retryLater(); return; }
                final String url = "http://" + host + ":" + PORT + "/?t=" + token;
                ui.post(new Runnable() { public void run() { web.loadUrl(url); } });
            }
        }).start();
    }

    void retryLater() {
        show("Esperando la PC…");
        ui.postDelayed(new Runnable() { public void run() { search(); } }, 5000);
    }

    /** Pregunta "CABINA?" por broadcast (y a la última dirección conocida) y espera la respuesta. */
    String discover() {
        DatagramSocket s = null;
        try {
            s = new DatagramSocket();
            s.setBroadcast(true);
            s.setSoTimeout(1500);
            byte[] q = "CABINA?".getBytes("UTF-8");
            String last = prefs.getString("host", null);
            for (int i = 0; i < 3; i++) {
                s.send(new DatagramPacket(q, q.length, InetAddress.getByName("255.255.255.255"), DISCOVERY));
                if (last != null) s.send(new DatagramPacket(q, q.length, InetAddress.getByName(last), DISCOVERY));
                try {
                    DatagramPacket p = new DatagramPacket(new byte[64], 64);
                    s.receive(p);
                    String h = p.getAddress().getHostAddress();
                    prefs.edit().putString("host", h).apply();
                    return h;
                } catch (SocketTimeoutException ignored) { }
            }
        } catch (Exception ignored) {
        } finally {
            if (s != null) s.close();
        }
        return null;
    }

    /** Pide emparejarse, muestra el código y espera a que lo acepten en la PC (10 min). */
    String pair(String host) {
        try {
            String base = "http://" + host + ":" + PORT;
            JSONObject r = http("POST", base + "/api/pair", new JSONObject().put("name", Build.MODEL).toString());
            show("Aceptá esta tablet en la PC<div style='font-size:72px;font-weight:200;margin-top:16px'>"
                    + r.getString("code") + "</div>");
            for (int i = 0; i < 300; i++) {
                Thread.sleep(2000);
                JSONObject st = http("GET", base + "/api/pair/" + r.getString("id"), null);
                if (!st.isNull("token")) {
                    String t = st.getString("token");
                    prefs.edit().putString("token", t).apply();
                    return t;
                }
            }
        } catch (Exception ignored) { }
        return null;
    }

    static JSONObject http(String method, String url, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(3000);
        c.setReadTimeout(5000);
        c.setRequestMethod(method);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            OutputStream o = c.getOutputStream();
            o.write(body.getBytes("UTF-8"));
            o.close();
        }
        InputStream in = c.getInputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        in.close();
        return new JSONObject(out.toString("UTF-8"));
    }

    void show(final String html) {
        ui.post(new Runnable() {
            public void run() {
                web.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'>"
                        + "<body style='margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
                        + "text-align:center;background:#07080a;color:#868d98;font:20px system-ui,Roboto,sans-serif'>"
                        + "<div>" + html + "</div>", "text/html", "UTF-8", null);
            }
        });
    }

    /** Abre la pantalla de inicio de Samsung (cualquier launcher que no sea Cabina). */
    void openOtherLauncher() {
        Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
        for (ResolveInfo ri : getPackageManager().queryIntentActivities(home, 0)) {
            String pkg = ri.activityInfo.packageName;
            if (pkg.equals(getPackageName()) || pkg.equals("com.android.settings")) continue;
            startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                    .setClassName(pkg, ri.activityInfo.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
    }

    /** Dictado de Google: el texto vuelve a la página con onDictado(texto). */
    void dictar() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-AR")
                .putExtra(RecognizerIntent.EXTRA_PROMPT, "Hablale a Claude");
        try {
            startActivityForResult(i, DICTADO);
        } catch (ActivityNotFoundException e) {
            web.evaluateJavascript("window.onDictado && onDictado(null, 'sin-voz')", null);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req != DICTADO) return;
        ArrayList<String> r = data == null ? null : data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        String text = (res == RESULT_OK && r != null && !r.isEmpty()) ? JSONObject.quote(r.get(0)) : "null";
        web.evaluateJavascript("window.onDictado && onDictado(" + text + ")", null);
    }

    class Bridge {
        @JavascriptInterface
        public void dictar() { ui.post(new Runnable() { public void run() { MainActivity.this.dictar(); } }); }

        @JavascriptInterface
        public void salir() { ui.post(new Runnable() { public void run() { openOtherLauncher(); } }); }

        @JavascriptInterface
        public void buscar() { ui.post(new Runnable() { public void run() { search(); } }); }
    }
}
