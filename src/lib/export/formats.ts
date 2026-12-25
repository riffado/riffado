/** Formats the text export (`/api/export`) can produce. */
export const EXPORT_FORMATS = ["json", "txt", "srt", "vtt"] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** The saved default format, or JSON when it is unset or not supported. */
export function resolveExportFormat(saved: unknown): ExportFormat {
    return EXPORT_FORMATS.find((format) => format === saved) ?? "json";
}
