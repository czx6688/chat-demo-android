package app.chatdemo.android;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.location.Address;
import android.location.Geocoder;
import android.location.LocationManager;
import android.os.Handler;
import android.os.Looper;
import android.os.CancellationSignal;
import androidx.core.location.LocationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(name = "CityLocation", permissions = @Permission(alias = "city", strings = Manifest.permission.ACCESS_COARSE_LOCATION))
public class CityLocationPlugin extends Plugin {
    private static final long TTL = 6 * 60 * 60 * 1000L;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService geocoding = Executors.newSingleThreadExecutor();
    private final AtomicLong generation = new AtomicLong();
    private boolean granted() { return getPermissionState("city") == PermissionState.GRANTED; }
    private SharedPreferences cache() { return getContext().getSharedPreferences("coarse-city", Context.MODE_PRIVATE); }
    private JSObject cached() {
        JSObject result = new JSObject();
        if (!granted()) return result;
        long stamp = cache().getLong("observed", 0);
        long age = System.currentTimeMillis() - stamp;
        if (stamp > 0 && age >= 0 && age < TTL) {
            result.put("country", cache().getString("country", ""));
            result.put("city", cache().getString("city", ""));
            result.put("observed", stamp);
        }
        return result;
    }
    @PluginMethod
    public void forget(PluginCall call) {
        generation.incrementAndGet();
        cache().edit().clear().apply();
        call.resolve();
    }
    @PluginMethod
    public void lookup(PluginCall call) {
        long current = generation.get();
        JSObject saved = cached();
        if (!granted() || (saved.has("observed") && System.currentTimeMillis() - saved.optLong("observed") < 1800000L)) {
            call.resolve(saved);
            return;
        }
        LocationManager manager = (LocationManager)getContext().getSystemService(Context.LOCATION_SERVICE);
        CancellationSignal cancel = new CancellationSignal();
        AtomicBoolean finished = new AtomicBoolean();
        AtomicBoolean replied = new AtomicBoolean();
        Runnable respond = () -> {
            if (replied.compareAndSet(false, true)) call.resolve(cached());
        };
        Runnable finish = () -> {
            if (finished.compareAndSet(false, true)) {
                cancel.cancel();
                main.removeCallbacks(respond);
                respond.run();
            }
        };
        // 现有缓存仍在有效期时尽快复用。后台刷新保留原来的截止时间。
        if (saved.has("observed")) main.postDelayed(respond, 150);
        main.postDelayed(finish, 3500);
        try {
            if (!Geocoder.isPresent() || !manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                finish.run();
                return;
            }
            LocationManagerCompat.getCurrentLocation(manager, LocationManager.NETWORK_PROVIDER, cancel, geocoding, location -> {
                try {
                    if (location == null || !granted() || finished.get()) return;
                    long stamp = location.getTime();
                    long age = System.currentTimeMillis() - stamp;
                    if (age < 0 || age >= TTL) return;
                    Geocoder coder = new Geocoder(getContext(), Locale.getDefault());
                    List<Address> addresses = coder.getFromLocation(location.getLatitude(), location.getLongitude(), 1);
                    if (addresses == null || addresses.isEmpty()) return;
                    Address address = addresses.get(0);
                    String country = address.getCountryName(), city = address.getLocality();
                    if (country != null && city != null && !city.trim().isEmpty() && !country.trim().isEmpty() && granted() && current == generation.get() && !finished.get()) {
                        cache().edit().putString("country", country).putString("city", city).putLong("observed", stamp).apply();
                    }
                } catch (Exception ignored) {
                    // A device may lack a working system geocoder.
                } finally {
                    main.removeCallbacks(finish);
                    finish.run();
                }
            });
        } catch (RuntimeException unavailable) {
            main.removeCallbacks(finish);
            finish.run();
        }
    }
    @Override
    protected void handleOnDestroy() {
        geocoding.shutdownNow();
        super.handleOnDestroy();
    }
}
