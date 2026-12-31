import { useEffect, useRef } from "react";

/**
 * Runs `flush` when the component unmounts and when the tab is closed,
 * reloaded or navigated away, where React doesn't run cleanups. Requests it
 * starts need `keepalive: true` to outlive the page.
 */
export function useFlushOnLeave(flush: () => void) {
    const flushRef = useRef(flush);

    useEffect(() => {
        flushRef.current = flush;
    });

    useEffect(() => {
        const run = () => flushRef.current();
        window.addEventListener("pagehide", run);
        return () => {
            window.removeEventListener("pagehide", run);
            run();
        };
    }, []);
}
