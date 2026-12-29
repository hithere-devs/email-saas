import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { watchKeyboard } from "@/lib/keyboard";
import { startPhone } from "@/lib/phone";
import { catchDownloads } from "@/lib/save-file";
import { router } from "@/router";
import "@/styles/globals.css";

startPhone();
watchKeyboard();
catchDownloads();
createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
