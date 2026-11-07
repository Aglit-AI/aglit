package ai.aglit.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.View;
import com.facebook.react.bridge.*;
import com.facebook.react.common.LifecycleState;
import com.facebook.react.uimanager.UIManagerHelper;
import com.oney.WebRTCModule.AbstractVideoCaptureController;
import com.oney.WebRTCModule.AglitViewStreamAdapter;
import com.oney.WebRTCModule.WebRTCModule;
import org.webrtc.*;
import java.io.ByteArrayOutputStream;
import java.lang.ref.WeakReference;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;

/** Captures only the native composition's owned desktop subtree, never the phone display. */
public final class MobileComputerCaptureModule extends ReactContextBaseJavaModule implements LifecycleEventListener {
    private final ReactApplicationContext context;
    private final ConcurrentHashMap<String, OwnedStream> streams = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private final Semaphore captureSlots = new Semaphore(2);
    private static final class OwnedStream {
        final Controller controller; final String track; final WebRTCModule rtc; final AtomicBoolean reservation;
        OwnedStream(Controller controller, String track, WebRTCModule rtc, AtomicBoolean reservation) {
            this.controller = controller; this.track = track; this.rtc = rtc; this.reservation = reservation;
        }
    }
    public MobileComputerCaptureModule(ReactApplicationContext context) {
        super(context); this.context = context; context.addLifecycleEventListener(this);
    }
    @Override public String getName() { return "MobileComputerCaptureModule"; }
    @Override public Map<String, Object> getConstants() {
        Map<String, Object> values = new HashMap<>();
        values.put("linked", true); values.put("simulator", false);
        values.put("diagnosticAvailable", false); values.put("viewRenderAvailable", true);
        return values;
    }
    private View ownedView(int tag) {
        if (closed || context.getLifecycleState() != LifecycleState.RESUMED || tag <= 0)
            throw new IllegalStateException("Return to Aglit to capture its desktop");
        View view = UIManagerHelper.getUIManagerForReactTag(context, tag).resolveView(tag);
        if (view == null || !view.isAttachedToWindow() || view.getWidth() < 2 || view.getHeight() < 2)
            throw new IllegalStateException("A laid-out native desktop is required");
        return view;
    }
    private static Bitmap draw(View view) {
        float scale = Math.min(1f, 1024f / Math.max(view.getWidth(), view.getHeight()));
        int width = Math.max(2, ((int) (view.getWidth() * scale)) & ~1);
        int height = Math.max(2, ((int) (view.getHeight() * scale)) & ~1);
        Bitmap image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(image); canvas.scale((float) width / view.getWidth(), (float) height / view.getHeight());
        view.draw(canvas); return image;
    }
    @ReactMethod public void snapshotDesktopView(int tag, Promise promise) {
        UiThreadUtil.runOnUiThread(() -> {
            Bitmap image = null;
            try {
                image = draw(ownedView(tag)); ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                image.compress(Bitmap.CompressFormat.JPEG, 75, bytes);
                if (bytes.size() > 440000) { bytes.reset(); image.compress(Bitmap.CompressFormat.JPEG, 40, bytes); }
                if (bytes.size() < 1 || bytes.size() > 440000) throw new IllegalStateException("Desktop frame exceeded its bounds");
                WritableMap result = Arguments.createMap(); result.putString("mimeType", "image/jpeg");
                result.putInt("width", image.getWidth()); result.putInt("height", image.getHeight());
                result.putString("base64", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)); promise.resolve(result);
            } catch (Exception error) { promise.reject("capture", error.getMessage(), error); }
            finally { if (image != null) image.recycle(); }
        });
    }
    @ReactMethod public void start(String mode, Promise promise) { promise.reject("capture", "Choose the owned desktop view"); }
    @ReactMethod public void startViewCapture(int tag, Promise promise) {
        UiThreadUtil.runOnUiThread(() -> {
            final AtomicBoolean reservation = new AtomicBoolean();
            try {
                View view = ownedView(tag);
                WebRTCModule rtc = context.getNativeModule(WebRTCModule.class);
                if (rtc == null) throw new IllegalStateException("Native WebRTC is unavailable");
                if (!captureSlots.tryAcquire()) throw new IllegalStateException("Desktop capture limit reached");
                reservation.set(true);
                Controller controller = new Controller(context, view, this::streamEnded);
                AglitViewStreamAdapter.create(rtc, controller, new AglitViewStreamAdapter.Result() {
                    public void created(String id, String track, ArrayList<WritableMap> tracks) {
                        if (closed || controller.ended || context.getLifecycleState() != LifecycleState.RESUMED) {
                            controller.stopCapture(); releaseRegistered(rtc, id, track);
                            if (reservation.compareAndSet(true, false)) captureSlots.release();
                            promise.reject("capture", "Desktop capture ended"); return;
                        }
                        streams.put(id, new OwnedStream(controller, track, rtc, reservation));
                        WritableMap result = Arguments.createMap(); WritableArray info = Arguments.createArray();
                        for (WritableMap item : tracks) info.pushMap(item);
                        result.putString("streamId", id); result.putString("streamReactTag", id);
                        result.putArray("tracks", info); result.putString("source", "view-render"); promise.resolve(result);
                    }
                    public void failed(Exception error) {
                        if (reservation.compareAndSet(true, false)) captureSlots.release();
                        promise.reject("capture", error.getMessage(), error);
                    }
                });
            } catch (Exception error) {
                if (reservation.compareAndSet(true, false)) captureSlots.release();
                promise.reject("capture", error.getMessage(), error);
            }
        });
    }
    @ReactMethod public void stop(String id, Promise promise) {
        OwnedStream stream = streams.remove(id);
        if (stream != null) {
            stream.controller.stopCapture();
            if (stream.reservation.compareAndSet(true, false)) captureSlots.release();
        }
        // The owning JS MediaStream releases its registered tracks in its finally block.
        promise.resolve(null);
    }
    private static void releaseRegistered(WebRTCModule rtc, String id, String track) {
        rtc.mediaStreamRemoveTrack(id, -1, track);
        rtc.mediaStreamTrackRelease(track);
        rtc.mediaStreamRelease(id);
    }
    private void streamEnded(Controller controller) {
        for (Map.Entry<String, OwnedStream> entry : streams.entrySet()) {
            OwnedStream stream = entry.getValue();
            if (stream.controller != controller || !streams.remove(entry.getKey(), stream)) continue;
            if (stream.reservation.compareAndSet(true, false)) captureSlots.release();
            releaseRegistered(stream.rtc, entry.getKey(), stream.track);
        }
    }
    @Override public void onHostResume() {}
    @Override public void onHostPause() {
        for (Map.Entry<String, OwnedStream> entry : streams.entrySet()) {
            OwnedStream stream = entry.getValue();
            if (!streams.remove(entry.getKey(), stream)) continue;
            stream.controller.end();
            if (stream.reservation.compareAndSet(true, false)) captureSlots.release();
            releaseRegistered(stream.rtc, entry.getKey(), stream.track);
        }
    }
    @Override public void onHostDestroy() { onHostPause(); }
    @Override public void invalidate() {
        closed = true; context.removeLifecycleEventListener(this); onHostPause(); super.invalidate();
    }
    private static final class Controller extends AbstractVideoCaptureController {
        private final ReactApplicationContext context;
        private final WeakReference<View> view;
        private Capturer owned;
        private final java.util.function.Consumer<Controller> onEnded;
        private volatile boolean ended;
        Controller(ReactApplicationContext context, View view, java.util.function.Consumer<Controller> onEnded) {
            super(Math.max(2, ((int) (view.getWidth() * Math.min(1f, 1024f / Math.max(view.getWidth(), view.getHeight())))) & ~1),
                  Math.max(2, ((int) (view.getHeight() * Math.min(1f, 1024f / Math.max(view.getWidth(), view.getHeight())))) & ~1), 3);
            this.context = context; this.view = new WeakReference<>(view); this.onEnded = onEnded;
        }
        @Override public String getDeviceId() { return "aglit-owned-desktop"; }
        @Override protected VideoCapturer createVideoCapturer() { owned = new Capturer(this); return owned; }
        void end() { if (owned != null) owned.end(); }
        void ended() {
            if (ended) return; ended = true;
            try { if (capturerEventsListener != null) capturerEventsListener.onCapturerEnded(); } catch (RuntimeException ignored) {}
            onEnded.accept(this);
        }
    }
    private static final class Capturer implements VideoCapturer {
        private final Controller owner;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final ExecutorService worker = Executors.newSingleThreadExecutor();
        private final AtomicBoolean busy = new AtomicBoolean();
        private volatile boolean running, disposed;
        private volatile int generation;
        private CapturerObserver observer;
        Capturer(Controller owner) { this.owner = owner; }
        @Override public void initialize(SurfaceTextureHelper helper, Context context, CapturerObserver observer) { this.observer = observer; }
        @Override public void startCapture(int width, int height, int fps) {
            if (disposed || running || owner.ended) return; running = true; generation++; observer.onCapturerStarted(true); main.post(frame);
        }
        @Override public void stopCapture() {
            boolean wasRunning = running; running = false; generation++; main.removeCallbacks(frame);
            if (wasRunning && observer != null) observer.onCapturerStopped();
        }
        void end() { stopCapture(); owner.ended(); }
        @Override public void changeCaptureFormat(int width, int height, int fps) {}
        @Override public boolean isScreencast() { return true; }
        @Override public void dispose() { disposed = true; stopCapture(); worker.shutdownNow(); }
        private final Runnable frame = new Runnable() {
            @Override public void run() {
                if (!running || disposed) return;
                View view = owner.view.get();
                if (owner.context.getLifecycleState() != LifecycleState.RESUMED || view == null || !view.isAttachedToWindow()) { end(); return; }
                if (view.getWidth() < 2 || view.getHeight() < 2) { main.postDelayed(this, 333); return; }
                if (!busy.compareAndSet(false, true)) { main.postDelayed(this, 333); return; }
                Bitmap image = null;
                try {
                    image = draw(view); final Bitmap pixels = image; final int current = generation;
                    worker.execute(() -> {
                        JavaI420Buffer buffer = null;
                        try {
                            buffer = convert(pixels);
                            if (running && !disposed && generation == current) {
                                VideoFrame video = new VideoFrame(buffer, 0, System.nanoTime()); buffer = null;
                                try { observer.onFrameCaptured(video); } finally { video.release(); }
                            }
                        } catch (RuntimeException error) { end(); }
                        finally { if (buffer != null) buffer.release(); pixels.recycle(); busy.set(false); }
                    });
                } catch (RuntimeException error) { if (image != null) image.recycle(); busy.set(false); end(); return; }
                if (running) main.postDelayed(this, 333);
            }
        };
        private static JavaI420Buffer convert(Bitmap image) {
            int width = image.getWidth(), height = image.getHeight(); int[] pixels = new int[width * height];
            image.getPixels(pixels, 0, width, 0, 0, width, height); JavaI420Buffer result = JavaI420Buffer.allocate(width, height);
            ByteBuffer y = result.getDataY(), u = result.getDataU(), v = result.getDataV();
            boolean complete = false;
            try {
            for (int row = 0; row < height; row++) for (int col = 0; col < width; col++) {
                int p = pixels[row * width + col], red = (p >> 16) & 255, green = (p >> 8) & 255, blue = p & 255;
                y.put(row * result.getStrideY() + col, (byte) (((66 * red + 129 * green + 25 * blue + 128) >> 8) + 16));
                if ((row & 1) == 0 && (col & 1) == 0) {
                    int rs = 0, gs = 0, bs = 0;
                    for (int dy = 0; dy < 2; dy++) for (int dx = 0; dx < 2; dx++) {
                        int sample = pixels[(row + dy) * width + col + dx]; rs += (sample >> 16) & 255; gs += (sample >> 8) & 255; bs += sample & 255;
                    }
                    rs /= 4; gs /= 4; bs /= 4;
                    u.put((row / 2) * result.getStrideU() + col / 2, (byte) (((-38 * rs - 74 * gs + 112 * bs + 128) >> 8) + 128));
                    v.put((row / 2) * result.getStrideV() + col / 2, (byte) (((112 * rs - 94 * gs - 18 * bs + 128) >> 8) + 128));
                }
            }
            complete = true; return result;
            } finally { if (!complete) result.release(); }
        }
    }
}
