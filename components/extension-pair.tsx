"use client";

import { useState } from "react";
import { createExtensionTokenAction, revokeExtensionTokensAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ExtensionPair() {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setError(null);
          void createExtensionTokenAction()
            .then(setToken)
            .catch(() => setError("Could not create a token."));
        }}
      >
        Create pairing token
      </Button>
      {token ? (
        <label className="grid gap-1 text-[12px] text-muted-foreground">
          Paste this into the extension once. It is not shown again.
          <Input readOnly value={token} onFocus={(event) => event.currentTarget.select()} />
        </label>
      ) : null}
      <p className="text-[12px] text-muted-foreground">Tokens expire after 90 days. You can keep up to 5.</p>
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          setError(null);
          void revokeExtensionTokensAction()
            .then((n) => (setToken(null), setError(n ? `Signed out ${n} paired extension${n > 1 ? "s" : ""}.` : "No paired extensions.")))
            .catch(() => setError("Could not revoke tokens."));
        }}
      >
        Revoke all pairing tokens
      </Button>
      {error ? <p className="text-[12px] text-muted-foreground">{error}</p> : null}
    </div>
  );
}
