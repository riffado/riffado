/// <reference lib="webworker" />

/**
 * Tells the page when the worker can't load. The bundler loads worker modules
 * asynchronously, so an error thrown by one of them is only an unhandled
 * rejection in here and never reaches the page's `error` event. Must be the
 * worker's first import, so it listens before the others run.
 */
self.addEventListener("unhandledrejection", ({ reason }) => {
    self.postMessage({
        type: "load-failure",
        error: reason instanceof Error ? reason.message : String(reason),
    });
});

export {};
