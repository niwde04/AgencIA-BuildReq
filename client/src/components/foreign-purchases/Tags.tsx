import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Back,
  Contents,
  Field,
  LoadError,
  type Access,
  type Tag,
} from "./common";

function TagEditor({ tag, done }: { tag?: Tag; done: () => void }) {
  const [name, setName] = useState(tag?.name ?? "");
  const [account, setAccount] = useState(tag?.account ?? "");
  const [sapCode, setSapCode] = useState(tag?.sapCode ?? "");
  const [active, setActive] = useState(tag?.active ?? true);
  const utils = trpc.useUtils();
  const save = trpc.foreignPurchases.saveTag.useMutation({
    onSuccess: async () => {
      await utils.foreignPurchases.tags.invalidate();
      toast.success("Etiqueta guardada");
      done();
    },
  });
  return (
    <form
      className="space-y-4 rounded-lg border p-4"
      onSubmit={e => {
        e.preventDefault();
        save.mutate({
          id: tag?.id,
          name: name.trim(),
          account: account.trim(),
          sapCode: sapCode.trim(),
          active,
        });
      }}
    >
      <h3 className="font-semibold">
        {tag ? "Editar etiqueta" : "Nueva etiqueta de cargo"}
      </h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nombre">
          <Input
            value={name}
            maxLength={100}
            required
            onChange={e => setName(e.target.value)}
          />
        </Field>
        <Field label="Cuenta transitoria">
          <Input
            value={account}
            maxLength={80}
            onChange={e => setAccount(e.target.value)}
          />
        </Field>
        <Field label="Código de costo en SAP">
          <Input
            value={sapCode}
            maxLength={80}
            onChange={e => setSapCode(e.target.value)}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={active}
          onChange={e => setActive(e.target.checked)}
        />
        Activa para nuevos cargos
      </label>
      {save.error && (
        <p className="text-sm text-destructive" role="alert">
          {save.error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Guardando…" : "Guardar etiqueta"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={done}
        >
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function Tags({ access }: { access: Access }) {
  const q = trpc.foreignPurchases.tags.useQuery();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const current = q.data?.find(t => t.id === editing);
  const showEditor =
    editing === "new" ? access.createTags : access.manageTags && !!current;
  return (
    <div className="space-y-4">
      <Back />
      <h1 className="text-2xl font-bold">Etiquetas de costos de importación</h1>
      <Contents title="Catálogo de cargos">
        {access.createTags && !showEditor && (
          <Button onClick={() => setEditing("new")}>Nueva etiqueta</Button>
        )}
        {showEditor && (
          <TagEditor
            key={editing}
            tag={current}
            done={() => setEditing(null)}
          />
        )}
        {q.isLoading && <p role="status">Cargando etiquetas…</p>}
        {q.error ? (
          <LoadError message={q.error.message} retry={q.refetch} />
        ) : (
          q.data?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Todavía no hay etiquetas para asignar a los gastos del embarque.
            </p>
          )
        )}
        <ul className="divide-y">
          {q.data?.map(t => (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
            >
              <div className="min-w-0">
                <p className="font-semibold">
                  {t.name} · {t.active ? "Activa" : "Inactiva"}
                </p>
                <p className="text-muted-foreground">
                  Cuenta {t.account || "pendiente"} · Código SAP{" "}
                  {t.sapCode || "pendiente"}
                </p>
              </div>
              {access.manageTags && !showEditor && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={"Editar " + t.name}
                  onClick={() => setEditing(t.id)}
                >
                  Editar
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Contents>
    </div>
  );
}
