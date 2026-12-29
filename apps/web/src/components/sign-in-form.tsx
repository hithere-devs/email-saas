import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { afterSignIn } from "@/lib/app-request";
import { authClient } from "@/lib/auth-client";

/** `canJoin` is false on a private server, where nobody new can make an account. */
export function SignInForm({ canJoin }: { canJoin: boolean }) {
  const [creating, setCreating] = useState(false);
  const submit = useMutation({
    mutationFn: async (form: FormData) => {
      const email = String(form.get("email"));
      const password = String(form.get("password"));
      const { error } = creating
        ? await authClient.signUp.email({ email, password, name: String(form.get("name")) })
        : await authClient.signIn.email({ email, password });
      if (error) throw new Error(error.message ?? "That did not work. Try again.");
      window.location.assign(afterSignIn("/mail"));
    },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit.mutate(new FormData(event.currentTarget));
      }}
    >
      {creating && (
        <label className="grid gap-1.5 font-semibold">
          Your name
          <input
            className="input sheet h-11 font-normal"
            name="name"
            autoComplete="name"
            required
            maxLength={100}
          />
        </label>
      )}
      <label className="grid gap-1.5 font-semibold">
        Email
        <input
          className="input sheet h-11 font-normal"
          name="email"
          type="email"
          autoComplete="email"
          required
        />
      </label>
      <label className="grid gap-1.5 font-semibold">
        Password
        <input
          className="input sheet h-11 font-normal"
          name="password"
          type="password"
          autoComplete={creating ? "new-password" : "current-password"}
          minLength={creating ? 10 : undefined}
          aria-describedby={creating ? "password-hint" : undefined}
          required
        />
        {creating && (
          <span id="password-hint" className="font-normal text-soft">
            At least 10 characters.
          </span>
        )}
      </label>
      {submit.isError && (
        <p role="alert" className="font-medium text-ember">
          {submit.error.message}
        </p>
      )}
      <button type="submit" className="btn btn-go h-11 text-lg" disabled={submit.isPending}>
        {creating ? "Create account" : "Sign in"}
      </button>
      {canJoin && (
        <button
          type="button"
          className="btn btn-text h-11"
          onClick={() => {
            setCreating(!creating);
            submit.reset();
          }}
        >
          {creating ? "I already have an account" : "Create an account"}
        </button>
      )}
    </form>
  );
}
