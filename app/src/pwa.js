// Registers the service worker, so the app can be installed, shows the offline
// page without a connection, and can receive notifications.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
