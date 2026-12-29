import { toast } from "sonner";
import { isApple, isInstalled } from "./phone";

/** What a file is called: what the server says, or else what the link says. */
export function fileName(disposition: string | null, link: string) {
  const said = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  return (said && decodeURIComponent(said)) || link || "file";
}

async function share(file: File) {
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    const { name } = error as Error;
    // They closed it without choosing anything.
    if (name === "AbortError") return;
    if (name !== "NotAllowedError") throw error;
    // It took so long to arrive that the phone wants another tap first.
    toast(`${file.name} is ready.`, {
      duration: 30_000,
      action: { label: "Open", onClick: () => void share(file).catch(failed) },
    });
  }
}
const failed = () => void toast("That file did not open. Check your connection and try again.");

/**
 * In the app on an iPhone's home screen, a download takes the place of the whole app, without a way
 * back. So a file goes to the phone's own sheet there, which saves it or hands it to another app.
 */
export function catchDownloads() {
  if (!isInstalled() || !isApple() || !navigator.share) return;
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[download]");
    if (!link || event.defaultPrevented) return;
    event.preventDefault();
    const slow = setTimeout(() => toast("Getting the file", { id: "file" }), 700);
    fetch(link.href)
      .then(async (answer) => {
        if (!answer.ok) throw new Error(answer.statusText);
        const name = fileName(answer.headers.get("Content-Disposition"), link.download);
        const file = new File([await answer.blob()], name);
        toast.dismiss("file");
        clearTimeout(slow);
        await share(file);
      })
      .catch(failed)
      .finally(() => clearTimeout(slow));
  });
}
