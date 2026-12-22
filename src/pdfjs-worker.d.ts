/**
 * pdf.js's legacy worker module is imported lazily by the server PDF adapter
 * so it can register `globalThis.pdfjsWorker` before parsing. It is used for
 * that side effect; this declaration only tells TypeScript the module exists.
 */
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
