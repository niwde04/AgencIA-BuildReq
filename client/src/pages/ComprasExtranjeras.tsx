import { useState } from "react";
import { Link, useSearch } from "wouter";
import { Plus, Tags as TagsIcon } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { DataPagination } from "@/components/DataPagination";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ForeignOrder } from "@/components/foreign-purchases/Order";
import { ForeignShipment } from "@/components/foreign-purchases/Shipment";
import { Tags } from "@/components/foreign-purchases/Tags";
import {
  VirtualConsumptionQueue,
  VirtualInvoiceReview,
} from "@/components/foreign-purchases/VirtualInvoiceReview";
import {
  base,
  Back,
  Contents,
  LoadError,
  ShipmentStatus,
  type Access,
} from "@/components/foreign-purchases/common";

function Orders() {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const search = useDebouncedValue(filter).trim();
  const result = trpc.purchaseOrders.listPage.useQuery({
    purchaseType: "extranjera",
    search: search || undefined,
    page,
    pageSize: 25,
    includePrintedDocumentContent: false,
  });
  return (
    <Contents title="Órdenes extranjeras">
      <Input
        type="search"
        aria-label="Buscar orden extranjera"
        placeholder="Buscar orden por número, proyecto o proveedor"
        value={filter}
        onChange={e => {
          setFilter(e.target.value);
          setPage(1);
        }}
      />
      {result.isLoading && <p role="status">Cargando órdenes…</p>}
      {result.error && (
        <LoadError message={result.error.message} retry={result.refetch} />
      )}
      {result.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No hay órdenes extranjeras para esta búsqueda.
        </p>
      )}
      <ul className="divide-y">
        {result.data?.items.map(row => (
          <li key={row.purchaseOrder.id}>
            <Link
              href={base + "?orden=" + row.purchaseOrder.id}
              className="flex flex-wrap justify-between gap-2 rounded p-3 text-sm hover:bg-muted focus-visible:outline"
            >
              <span>
                <span className="font-semibold">
                  {row.purchaseOrder.orderNumber}
                </span>
                <span className="block text-muted-foreground">
                  {row.supplier?.name ?? "Proveedor pendiente"}
                </span>
              </span>
              <span>{row.project?.name}</span>
            </Link>
          </li>
        ))}
      </ul>
      {result.data && (
        <DataPagination
          page={result.data.page}
          pageSize={result.data.pageSize}
          total={result.data.total}
          totalPages={result.data.totalPages}
          onPageChange={setPage}
        />
      )}
    </Contents>
  );
}

function Shipments() {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const search = useDebouncedValue(filter).trim();
  const q = trpc.foreignPurchases.list.useQuery({
    search: search || undefined,
    page,
  });
  return (
    <Contents title="Nacionalizaciones">
      <Input
        type="search"
        aria-label="Buscar nacionalización por referencia"
        placeholder="Buscar por referencia del embarque"
        value={filter}
        onChange={e => {
          setFilter(e.target.value);
          setPage(1);
        }}
      />
      {q.isLoading && <p role="status">Cargando nacionalizaciones…</p>}
      {q.error && <LoadError message={q.error.message} retry={q.refetch} />}
      {q.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No se encontraron nacionalizaciones.
        </p>
      )}
      <ul className="divide-y">
        {q.data?.map(s => (
          <li key={s.id}>
            <Link
              href={base + "?embarque=" + s.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded p-3 text-sm hover:bg-muted focus-visible:outline"
            >
              <span className="font-semibold">{s.reference}</span>
              <ShipmentStatus value={s.status} />
            </Link>
          </li>
        ))}
      </ul>
      <nav
        className="flex items-center justify-end gap-3 text-sm"
        aria-label="Páginas de nacionalizaciones"
      >
        <Button
          variant="outline"
          size="sm"
          disabled={page === 1 || q.isFetching}
          onClick={() => setPage(p => p - 1)}
        >
          Anterior
        </Button>
        <span>Página {page}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={q.isFetching || !q.data || q.data.length < 25}
          onClick={() => setPage(p => p + 1)}
        >
          Siguiente
        </Button>
      </nav>
    </Contents>
  );
}

function Index({
  access,
  orders,
  allowOrders,
}: {
  access: Access;
  orders: boolean;
  allowOrders: boolean;
}) {
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Compras extranjeras</h1>
        <div className="flex flex-wrap gap-2">
          {(access.prepare || access.review || access.post) && (
            <Button variant="outline" asChild>
              <Link href={base + "?consumo=1"}>Consumo por proyecto</Link>
            </Button>
          )}
          <Button variant="outline" asChild>
            <Link href={base + "?etiquetas=1"}>
              <TagsIcon />
              Etiquetas de cargos
            </Link>
          </Button>
          {access.prepare && (
            <Button asChild>
              <Link href={base + "?nuevo=1"}>
                <Plus />
                Nueva nacionalización
              </Link>
            </Button>
          )}
        </div>
      </header>
      {allowOrders && (
        <nav
          aria-label="Secciones de compras extranjeras"
          className="flex flex-wrap gap-2"
        >
          <Button asChild variant={orders ? "outline" : "secondary"}>
            <Link href={base} aria-current={orders ? undefined : "page"}>
              Nacionalizaciones
            </Link>
          </Button>
          <Button asChild variant={orders ? "secondary" : "outline"}>
            <Link
              href={base + "?ordenes=1"}
              aria-current={orders ? "page" : undefined}
            >
              Órdenes extranjeras
            </Link>
          </Button>
        </nav>
      )}
      {orders && allowOrders ? <Orders /> : <Shipments />}
    </div>
  );
}

export default function ComprasExtranjeras() {
  const { user } = useAuth();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const q = trpc.foreignPurchases.capabilities.useQuery();
  if (q.isLoading) return <p role="status">Cargando compras extranjeras…</p>;
  if (q.error) return <LoadError message={q.error.message} retry={q.refetch} />;
  if (!q.data?.read)
    return (
      <p role="alert">Su usuario no tiene acceso a compras extranjeras.</p>
    );
  const id = (name: string) => {
    const n = Number(params.get(name));
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  const order = id("orden"),
    shipment = id("embarque");
  const invoice = id("facturaConsumo");
  if (
    (invoice || params.has("consumo")) &&
    !(q.data.prepare || q.data.review || q.data.post)
  )
    return (
      <div className="space-y-3">
        <Back />
        <p role="alert">
          Su usuario no tiene acceso al consumo por proyecto de facturas.
        </p>
      </div>
    );
  if (invoice) return <VirtualInvoiceReview key={invoice} id={invoice} />;
  if (params.has("consumo"))
    return <VirtualConsumptionQueue canPrepare={q.data.prepare} />;
  if (params.has("etiquetas")) return <Tags manage={q.data.manageTags} />;
  if (order) return <ForeignOrder key={order} id={order} />;
  if (shipment || params.has("nuevo"))
    return (
      <ForeignShipment
        key={shipment ?? "new"}
        id={shipment}
        orderId={id("origen")}
        access={q.data}
      />
    );
  if (
    params.has("orden") ||
    params.has("embarque") ||
    params.has("facturaConsumo")
  )
    return (
      <p role="alert">
        El identificador del documento no es válido.{" "}
        <Link className="underline" href={base}>
          Volver al listado
        </Link>
      </p>
    );
  return (
    <Index
      access={q.data}
      orders={params.has("ordenes")}
      allowOrders={
        user?.buildreqRole !== "financiero" || user?.role === "admin"
      }
    />
  );
}
