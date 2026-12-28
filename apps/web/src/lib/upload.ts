import type { MailFile } from "./trpc";

export const MAX_BYTES = 20 * 1024 * 1024;

/** Sorts new files into ones that fit in the message and ones that do not. */
export function whatFits<T extends { name: string; size: number }>(used: number, files: T[]) {
  let total = used;
  const fits: T[] = [];
  const tooLarge: T[] = [];
  for (const file of files) {
    if (total + file.size > MAX_BYTES) tooLarge.push(file);
    else {
      total += file.size;
      fits.push(file);
    }
  }
  return { fits, tooLarge };
}

/** Sends one file. fetch cannot report progress for uploads, so this uses the older request. */
export function upload(file: File, onProgress: (share: number) => void, signal: AbortSignal) {
  return new Promise<MailFile>((resolve, reject) => {
    const request = new XMLHttpRequest();
    const body = new FormData();
    body.append("file", file);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      if (request.status < 300) return resolve(JSON.parse(request.responseText));
      reject(new Error(request.responseText.slice(0, 200) || "The server did not take this file."));
    };
    request.onerror = () => reject(new Error("The upload stopped. Check your connection."));
    request.onabort = () => reject(new DOMException("Stopped", "AbortError"));
    signal.addEventListener("abort", () => request.abort());
    request.open("POST", "/api/files");
    request.send(body);
  });
}
