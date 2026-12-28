import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignInForm() {
  const [creating, setCreating] = useState(false);
  const submit = useMutation({
    mutationFn: async (form: FormData) => {
      const email = String(form.get("email"));
      const password = String(form.get("password"));
      const { error } = creating
        ? await authClient.signUp.email({ email, password, name: String(form.get("name")) })
        : await authClient.signIn.email({ email, password });
      if (error) throw new Error(error.message ?? "That did not work. Try again.");
      window.location.assign("/mail");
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
        <label className="grid gap-1.5 text-sm font-medium">
          Your name
          <input className="field" name="name" autoComplete="name" required maxLength={100} />
        </label>
      )}
      <label className="grid gap-1.5 text-sm font-medium">
        Email
        <input className="field" name="email" type="email" autoComplete="email" required />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        Password
        <input
          className="field"
          name="password"
          type="password"
          autoComplete={creating ? "new-password" : "current-password"}
          minLength={creating ? 10 : undefined}
          aria-describedby={creating ? "password-hint" : undefined}
          required
        />
        {creating && (
          <span id="password-hint" className="font-normal text-faded">
            At least 10 characters.
          </span>
        )}
      </label>
      {submit.isError && (
        <p role="alert" className="text-sm font-medium text-stamp">
          {submit.error.message}
        </p>
      )}
      <button type="submit" className="button button-ink h-11" disabled={submit.isPending}>
        {creating ? "Create account" : "Sign in"}
      </button>
      <button
        type="button"
        className="button button-quiet"
        onClick={() => {
          setCreating(!creating);
          submit.reset();
        }}
      >
        {creating ? "I already have an account" : "Create an account"}
      </button>
    </form>
  );
}
