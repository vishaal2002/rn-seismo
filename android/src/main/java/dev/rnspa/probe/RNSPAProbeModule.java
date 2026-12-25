package dev.rnspa.probe;

import android.content.Context;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Debug;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Choreographer;
import android.view.Display;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * UI-thread frame timing and process memory for rn-screen-performance-analyzer.
 * Inert until JS reads it: the first read starts a Choreographer callback, and
 * the callback removes itself when no read has arrived for STOP_AFTER_MS, so
 * nothing runs per frame while the analyzer is not recording.
 */
public class RNSPAProbeModule extends ReactContextBaseJavaModule implements Choreographer.FrameCallback {
    private static final long STOP_AFTER_MS = 5000;
    // A frame counts as missed when its interval is at least 1.5 refresh periods.
    private static final double MISSED_FRAME_FACTOR = 1.5;
    // Longer intervals mean the window was not drawing (screen off), not jank. Shorter stalls
    // count as missed frames; JS discards the window when the app goes to the background.
    private static final long PAUSE_NANOS = 10_000_000_000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService memoryReader = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();

    private boolean running = false;
    private long lastFrameNanos = 0;
    private long lastReadAtMs = 0;
    private long windowStartMs = 0;
    private int frames = 0;
    private int missedFrames = 0;
    private int slowFrames = 0;
    private long worstIntervalNanos = 0;
    private double periodNanos = 1e9 / 60.0;
    private double refreshRate = 60.0;

    private volatile long pssKb = -1;
    private volatile boolean memoryReadPending = false;

    public RNSPAProbeModule(ReactApplicationContext context) {
        super(context);
    }

    @NonNull
    @Override
    public String getName() {
        return "RNSPAProbe";
    }

    @Nullable
    @Override
    public Map<String, Object> getConstants() {
        Map<String, Object> constants = new HashMap<>();
        constants.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        constants.put("emulator", Build.FINGERPRINT.startsWith("generic")
                || Build.FINGERPRINT.contains("emulator")
                || Build.HARDWARE.contains("goldfish")
                || Build.HARDWARE.contains("ranchu")
                || Build.PRODUCT.contains("sdk"));
        return constants;
    }

    /** Frames since the previous call. Returns null on the first call, which only starts the tracker. */
    @ReactMethod(isBlockingSynchronousMethod = true)
    public WritableMap sampleFrames() {
        long now = SystemClock.uptimeMillis();
        synchronized (lock) {
            lastReadAtMs = now;
            if (!running) {
                running = true;
                lastFrameNanos = 0;
                resetWindow(now);
                mainHandler.post(this::startOnMainThread);
                return null;
            }
            WritableMap result = Arguments.createMap();
            result.putDouble("elapsedMs", now - windowStartMs);
            result.putInt("frames", frames);
            result.putInt("missedFrames", missedFrames);
            result.putInt("slowFrames", slowFrames);
            result.putDouble("worstFrameMs", worstIntervalNanos / 1e6);
            result.putDouble("refreshRate", refreshRate);
            resetWindow(now);
            return result;
        }
    }

    /**
     * Process PSS in KB from the previous read; the next value is read on a
     * background thread because Debug.getMemoryInfo can take several ms.
     */
    @ReactMethod(isBlockingSynchronousMethod = true)
    public double sampleMemoryKb() {
        if (!memoryReadPending) {
            memoryReadPending = true;
            memoryReader.execute(() -> {
                Debug.MemoryInfo info = new Debug.MemoryInfo();
                Debug.getMemoryInfo(info);
                pssKb = info.getTotalPss();
                memoryReadPending = false;
            });
        }
        return pssKb;
    }

    private void resetWindow(long now) {
        windowStartMs = now;
        frames = 0;
        missedFrames = 0;
        slowFrames = 0;
        worstIntervalNanos = 0;
    }

    private void startOnMainThread() {
        DisplayManager displays =
                (DisplayManager) getReactApplicationContext().getSystemService(Context.DISPLAY_SERVICE);
        Display display = displays == null ? null : displays.getDisplay(Display.DEFAULT_DISPLAY);
        synchronized (lock) {
            if (display != null && display.getRefreshRate() > 0) {
                refreshRate = display.getRefreshRate();
                periodNanos = 1e9 / refreshRate;
            }
        }
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void doFrame(long frameTimeNanos) {
        synchronized (lock) {
            if (SystemClock.uptimeMillis() - lastReadAtMs > STOP_AFTER_MS) {
                running = false;
                return;
            }
            long interval = frameTimeNanos - lastFrameNanos;
            if (lastFrameNanos > 0 && interval < PAUSE_NANOS) {
                frames += 1;
                worstIntervalNanos = Math.max(worstIntervalNanos, interval);
                if (interval >= periodNanos * MISSED_FRAME_FACTOR) {
                    slowFrames += 1;
                    missedFrames += (int) Math.round(interval / periodNanos) - 1;
                }
            }
            lastFrameNanos = frameTimeNanos;
        }
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void invalidate() {
        mainHandler.post(() -> Choreographer.getInstance().removeFrameCallback(this));
        memoryReader.shutdown();
        super.invalidate();
    }
}
