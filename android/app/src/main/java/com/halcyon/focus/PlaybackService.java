package com.halcyon.focus;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Foreground media service: holds a partial wake lock while a session is
 * playing so the soundscape keeps rendering with the screen off, and shows
 * a notification with Pause/Resume and End controls that drive the WebView.
 */
public class PlaybackService extends Service {

    public static final String CHANNEL_ID = "halcyon_playback";
    public static final int NOTIF_ID = 1;

    private PowerManager.WakeLock wakeLock;
    private String phase = "playing";
    private String mode = "focus";
    private int rem = -1;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID,
                    "Playback", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps Halcyon playing with the screen off");
            nm.createNotificationChannel(ch);
        }

        // MediaSession marks the app as an active media player: MIUI's
        // aggressive background freezer treats media apps far more gently,
        // and lock-screen media controls come for free.
        mediaSession = new MediaSession(this, "Halcyon");
        mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() { MainActivity.runJs("window.__halcyonToggle && window.__halcyonToggle()"); }
            @Override
            public void onPause() { MainActivity.runJs("window.__halcyonToggle && window.__halcyonToggle()"); }
            @Override
            public void onStop() { MainActivity.runJs("window.__halcyonStop && window.__halcyonStop()"); }
        });
        mediaSession.setActive(true);

        // Hold audio focus while playing so the mixer treats us as media.
        audioManager = (AudioManager) getSystemService(AUDIO_SERVICE);
        requestFocus();
    }

    private void requestFocus() {
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
            if (Build.VERSION.SDK_INT >= 26) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setWillPauseWhenDucked(false)
                        .build();
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN);
            }
        } catch (Exception ignored) { }
    }

    private void abandonFocus() {
        try {
            if (focusRequest != null) audioManager.abandonAudioFocusRequest(focusRequest);
        } catch (Exception ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent.getAction() == null ? "" : intent.getAction();
        switch (action) {
            case PlaybackService.ACTION_UPDATE:
                phase = intent.getStringExtra("phase");
                mode = intent.getStringExtra("mode");
                rem = intent.getIntExtra("rem", -1);
                sync();
                break;
            case PlaybackService.ACTION_TOGGLE:
                MainActivity.runJs("window.__halcyonToggle && window.__halcyonToggle()");
                break;
            case PlaybackService.ACTION_STOP:
                MainActivity.runJs("window.__halcyonStop && window.__halcyonStop()");
                release();
                stopSelf();
                return START_NOT_STICKY;
            default:
                phase = "playing";
                sync();
        }
        return START_STICKY;
    }

    /** Reflect the current state: foreground + wake lock when playing. */
    private void sync() {
        boolean playing = "playing".equals(phase);
        // MediaSession state — keeps the system aware we're actively playing
        mediaSession.setPlaybackState(new android.media.session.PlaybackState.Builder()
                .setState(playing
                        ? android.media.session.PlaybackState.STATE_PLAYING
                        : android.media.session.PlaybackState.STATE_PAUSED, 0, 1f)
                .setActions(android.media.session.PlaybackState.ACTION_PLAY
                        | android.media.session.PlaybackState.ACTION_PAUSE
                        | android.media.session.PlaybackState.ACTION_STOP)
                .build());
        try {
            mediaSession.setMetadata(new android.media.MediaMetadata.Builder()
                    .putString(android.media.MediaMetadata.METADATA_KEY_TITLE, "Halcyon")
                    .putString(android.media.MediaMetadata.METADATA_KEY_ARTIST,
                            MainActivity.getModeLabel(mode))
                    .build());
        } catch (Exception ignored) { }
        if (playing) {
            startInForeground();
            acquire();
        } else {
            startInForeground();
            release();
        }
    }

    private void startInForeground() {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private Notification buildNotification() {
        boolean playing = "playing".equals(phase);
        String label = MainActivity.getModeLabel(mode);
        String text;
        if (rem >= 0) {
            int h = rem / 3600, m = (rem % 3600) / 60, s = rem % 60;
            text = (playing ? "Playing" : "Paused") + " · " + label +
                    (h > 0 ? String.format(" · %d:%02d:%02d left", h, m, s)
                           : String.format(" · %d:%02d left", m, s));
        } else {
            text = (playing ? "Playing" : "Paused") + " · " + label + " · endless";
        }

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pOpen = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent toggle = new Intent(this, PlaybackService.class).setAction(ACTION_TOGGLE);
        PendingIntent pToggle = PendingIntent.getService(this, 1, toggle,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stop = new Intent(this, PlaybackService.class).setAction(ACTION_STOP);
        PendingIntent pStop = PendingIntent.getService(this, 2, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Halcyon")
                .setContentText(text)
                .setContentIntent(pOpen)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setColor(0xFF07090F)
                .addAction(new Notification.Action.Builder(null,
                        playing ? "Pause" : "Play", pToggle).build())
                .addAction(new Notification.Action.Builder(null,
                        "End", pStop).build());
        try {
            // media-style notification: lock-screen controls + "now playing" treatment
            b.setStyle(new Notification.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1));
        } catch (Exception ignored) { }
        return b.build();
    }

    private void acquire() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Halcyon:playback");
        wakeLock.acquire();
    }

    private void release() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    @Override
    public void onDestroy() {
        release();
        abandonFocus();
        try { mediaSession.setActive(false); mediaSession.release(); } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // app swiped away: stop cleanly so no silent service lingers
        release();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    /* ---------- static helpers used by the bridge ---------- */

    public static final String ACTION_UPDATE = "com.halcyon.focus.UPDATE";
    public static final String ACTION_TOGGLE = "com.halcyon.focus.TOGGLE";
    public static final String ACTION_STOP = "com.halcyon.focus.STOP";

    public static void update(Context ctx, String phase, String mode, int rem) {
        Intent i = new Intent(ctx, PlaybackService.class)
                .setAction(ACTION_UPDATE)
                .putExtra("phase", phase)
                .putExtra("mode", mode)
                .putExtra("rem", rem);
        try {
            ctx.startForegroundService(i);
        } catch (Exception e) {
            // app not in foreground anymore — service restrictions
            try { ctx.startService(i); } catch (Exception ignored) { }
        }
    }

    public static void stop(Context ctx) {
        ctx.startService(new Intent(ctx, PlaybackService.class).setAction(ACTION_STOP));
    }
}
