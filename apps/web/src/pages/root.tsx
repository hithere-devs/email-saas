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
    <main className="grid min-h-dvh content-center justify-items-start gap-4 px-6 lg:px-[8vw]">
      <h1 className="flare text-[clamp(2.5rem,6vw,5rem)]">There is no page here</h1>
      <Link to="/" className="btn btn-go h-11 px-5">
        Go to the start page
      </Link>
    </main>
  );
}

export function PageError() {
  return (
    <main className="grid min-h-dvh content-center justify-items-start gap-4 px-6 lg:px-[8vw]">
      <h1 className="flare text-[clamp(2.5rem,6vw,5rem)]">This page did not load</h1>
      <p className="text-xl text-soft">The server may be restarting. Your mail is safe.</p>
      <button
        type="button"
        className="btn btn-go h-11 px-5"
        onClick={() => window.location.reload()}
      >
        Try again
      </button>
    </main>
  );
}
