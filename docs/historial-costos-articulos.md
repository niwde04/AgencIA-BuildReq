# Último costo de los artículos

En **Artículos**, la columna **Último costo** muestra el costo unitario en lempiras sin ISV. **Ver historial** permite consultar el proveedor, la fecha de entrada, los documentos de origen, el precio en la moneda original, la tasa y la variación frente a la entrada anterior. Al filtrar por proveedor se comparan únicamente sus compras. El Excel del catálogo incluye el último costo, su fecha y el proveedor.

La consulta requiere acceso al catálogo y permiso para ver costos según `shared/article-costs.ts`. El servidor comprueba ambos permisos. El campo se calcula a partir del historial guardado por línea de recepción y es de solo lectura.

## Cuándo cambia el costo

- En compras locales se divide el subtotal sin ISV por la cantidad y se aplica la tasa del documento si está en dólares. El costo es **Provisional** al recibir y pasa a **Contabilizado** al contabilizar la factura. Una reversión lo devuelve a provisional.
- En compras extranjeras, **Pendiente de nacionalizar** conserva el costo anterior. Al contabilizar el embarque se usa el costo unitario nacionalizado, con su tasa y sus cargos. El reparto entre proyectos mantiene un solo registro por línea de recepción.
- Se toma la entrada válida más reciente por fecha de recepción. A igualdad de fecha prevalece el registro de historial con mayor identificador. Si se anula la recepción se recupera la entrada válida anterior.
- Solo cuentan artículos de inventario con costo y cantidad positivos. Los servicios y activos fijos se excluyen. Si aún no hay una compra válida, el campo queda sin importe.

## Puesta en marcha

Usar la misma `DATABASE_URL` que el servidor. Docker ejecuta la migración de la tabla al iniciar. Fuera de Docker, ejecutar `corepack pnpm db:migrate-article-cost-history` antes de iniciar la aplicación actualizada. La migración se puede repetir y requiere permisos de creación de tablas, índices y gestión de permisos.

La carga de compras anteriores se ejecuta por separado, con las migraciones de compras extranjeras ya instaladas. Primero consultar el resumen de solo lectura y comprobar el servidor y la base indicados en el resultado.

```sh
corepack pnpm db:backfill-article-cost-history
```

Aplicar la carga una vez y repetir la consulta para verificar que no queden líneas por procesar.

```sh
corepack pnpm db:backfill-article-cost-history --apply
corepack pnpm db:backfill-article-cost-history
```

La carga modifica únicamente el historial. Usa la línea de recepción como clave para evitar duplicados. Para volver a la versión anterior de la aplicación se puede conservar la tabla y repetir la carga cuando se reactive la función.
