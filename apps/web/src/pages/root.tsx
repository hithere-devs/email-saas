import { Link, Outlet } from "@tanstack/react-router";
import { Providers } from "@/components/providers";

export function Root() {
  return (
    <Providers>
      <Outlet />
    </Providers>
  );
}

export function NotFound() {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
      <h1 className="wide text-3xl font-bold">There is no page here</h1>
      <Link to="/" className="button button-line">
        Go to the start page
      </Link>
    </main>
  );
}

export function PageError() {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
      <h1 className="wide text-3xl font-bold">This page did not load</h1>
      <p className="text-faded">The server may be restarting. Your mail is safe.</p>
      <button type="button" className="button button-line" onClick={() => window.location.reload()}>
        Try again
      </button>
    </main>
  );
}
