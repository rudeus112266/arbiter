// Registers the service worker on pages other than the worker console
// (main.js registers it itself, for push). Needed so the app installs and
// shows the offline page from whichever page the user adds to home screen.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
