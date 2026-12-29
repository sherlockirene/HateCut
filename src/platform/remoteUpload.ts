import { remoteFailure, sessionHeaders } from "./remoteSession";

export const pendingUpload = "hatecut.remote.upload";
type Receipt = { state: "missing" } | { state: "pending" } | { state: "done"; id: string };

// Query without resending bytes. A closed socket can outlive the upload handler.
export function uploadReceipt(id: string): Promise<Receipt>;
export function uploadReceipt(id: string, failure: unknown): Promise<Receipt | { state: "conflict" }>;
export async function uploadReceipt(id: string, failure?: unknown): Promise<Receipt | { state: "conflict" }> {
  if ((failure as { code?: string } | null)?.code === "OPERATION_ID_CONFLICT") return { state: "conflict" };
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("/upload-status", { method: "POST", headers: sessionHeaders(""),
      body: JSON.stringify(id), signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw remoteFailure(response.status, "");
    const result: Receipt = await response.json();
    if (result.state !== "pending" || attempt >= 5) return result;
    await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
  }
}

// Browser fetch does not expose upload progress. Use the same session and error
// contract, and never interpret a transport failure as a failed transaction.
export function sendRecording(file: File, id: string, progress: (percent: number) => void, processing?: import("../features/projects/import/processingPlan").ProcessingPlan) {
  const xhr = new XMLHttpRequest();
  const done = new Promise<string>((resolve, reject) => {
    xhr.open("POST", "/upload");
    xhr.responseType = "json";
    xhr.timeout = 1800000;
    const headers = { ...sessionHeaders(""), "content-type": "application/octet-stream",
      "x-filename": encodeURIComponent(file.name.replace(/\.[^.]+$/, "")), "x-upload-id": id };
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    if (processing) xhr.setRequestHeader("x-processing", JSON.stringify(processing));
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) progress(Math.floor(100 * event.loaded / event.total));
    };
    xhr.upload.onload = () => progress(100);
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.id) resolve(xhr.response.id);
      else reject(remoteFailure(xhr.status, "", xhr.response));
    };
    xhr.onabort = () => reject(new DOMException("已取消上传。", "AbortError"));
    xhr.onerror = xhr.ontimeout = () => reject(Error("上传中断。"));
    xhr.send(file);
  });
  return { done, cancel: () => xhr.abort() };
}
