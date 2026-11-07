package com.oney.WebRTCModule;

import com.facebook.react.bridge.WritableMap;
import java.util.ArrayList;
import org.webrtc.MediaStreamTrack;
import org.webrtc.VideoTrack;

/** Adapt the pinned WebRTC module's local-track registry without reflection. */
public final class AglitViewStreamAdapter {
    public interface Result {
        void created(String streamId, String trackId, ArrayList<WritableMap> tracks);
        void failed(Exception error);
    }
    public static void create(WebRTCModule module, AbstractVideoCaptureController controller, Result result) {
        ThreadUtils.runOnExecutor(() -> {
            VideoTrack track = null;
            try {
                track = module.createVideoTrack(controller);
                if (track == null) throw new IllegalStateException("Desktop video source unavailable");
                final String trackId = track.id();
                module.createStream(new MediaStreamTrack[] { track },
                    (id, tracks) -> result.created(id, trackId, tracks));
            } catch (Exception error) {
                if (track != null) module.mediaStreamTrackRelease(track.id());
                else controller.dispose();
                result.failed(error);
            }
        });
    }
}
