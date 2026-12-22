/** Largest audio file the upload route accepts. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

/** User-facing message for a file over `MAX_UPLOAD_BYTES`. */
export const UPLOAD_TOO_LARGE_MESSAGE =
    "This file is too large. You can upload files up to 500 MB.";
