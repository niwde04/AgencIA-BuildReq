# Checkpoint de la integración BuildReq → SAP (ERP Sync)

Guardado el 1 de diciembre de 2026 en la rama `feat/sap-erp-sync` (worktree `.codex-worktrees/sap-erp-sync`), creada desde `main`. La rama tiene 28 commits locales, sin push, sin fusionar y sin desplegar.

- El análisis completo está en [integracion-sap-erp-sync.md](integracion-sap-erp-sync.md), con el orden de activación en la sección 8.
- Los 10 encargos con su especificación están en [encargos/](encargos/).

**Estado:** la integración está implementada, probada contra un PostgreSQL real con un ERP Sync simulado, y **apagada por defecto**. No se aplicó ninguna migración a una base real y no se envió nada a ERP Sync ni a SAP.

## Cómo retomar

1. **Respetar el cierre.** No fusionar ni desplegar antes del cierre del 6 de diciembre de 2026, que se acordó en la reunión del 30 de noviembre.
2. **Repetir la prueba integral** para confirmar que la rama sigue sana:

   ```powershell
   npm run test:erp-sync:db
   ```

   Necesita `ERP_SYNC_TEST_ADMIN_URL` apuntando a un PostgreSQL **local** (por ejemplo `postgres://postgres:clave@127.0.0.1:54329/postgres`). La prueba crea y borra su propia base. Si no hay Docker, sirve `embedded-postgres` 17 instalado fuera del proyecto.
3. **Correr las pruebas rápidas:**

   ```powershell
   npx vitest run server/erpSync server/invoiceAccounting.test.ts server/treasury.test.ts
   ```

   Hoy pasan 278 pruebas, y también `npx tsc --noEmit -p .` y `npx vite build`.
4. **Elegir el siguiente paso**, según lo que haya respondido Fabricio: ver la sección «Pendiente con Fabricio».

## Qué está construido

| Pieza | Dónde | Qué hace |
| --- | --- | --- |
| Cliente ERP Sync | `server/erpSync/client.ts` | Clasifica cada respuesta. Un POST sin respuesta clara queda «por verificar». No sigue redirecciones y nunca muestra la clave. |
| Mapeadores | `server/erpSync/mappers.ts` y `money.ts` | Arman proveedor, grupo financiero (ítem), factura y nota (sumarizadas por grupo **e** impuesto), retención, pago y conciliación, con centavos exactos. |
| Worker | `policy.ts`, `worker.ts` y `runner.ts` | Reintentos con espera, circuito de protección y confirmación de SAP hasta 24 h. Un envío incierto se busca por código; nunca se reenvía a ciegas. |
| Cola | `drizzle/20261201000000_erp_sync.sql` y `store.ts` | Tablas `private.erp_sync_*`, reserva con `FOR UPDATE SKIP LOCKED` e historial. |
| Captura | `capture.ts`, `server/db.ts` y `server/treasury.ts` | Al contabilizar una factura o un pago, se encola dentro de la misma transacción. |
| Armado | `assemble.ts` y `loaders.ts` | Lee los datos de BR y resuelve dependencias: proveedor, grupos y factura. |
| Aprobación | `hash.ts` y `admin.ts` | Nada sale sin aprobación. Guarda una copia exacta con su huella; si BR cambia el documento después de aprobarlo, vuelve a «Por aprobar». |
| Monitor | `/integracion-sap` (`client/src/pages/IntegracionSap.tsx`) | Tarjetas por grupo, aprobación en lote, diálogo «Último chequeo», anular con motivo, restaurar, «Corregir en SAP» e historial con usuario y nota. |
| Campos nuevos | Proveedores y Grupos financieros | «Origen» (local o extranjero) del proveedor y «Cuenta SAP» del grupo financiero. |

**Permisos:**

| Perfil | Puede |
| --- | --- |
| Contable y administrador | Aprobar, anular y marcar «Corregir en SAP» |
| Financiero y Administración Central | Solo ver |
| Administrador | Además, pausar o reanudar los envíos |

**Interruptores:**

| Variable | Por defecto | Efecto |
| --- | --- | --- |
| `ERP_SYNC_ENABLED` | `false` | Captura y worker |
| `ERP_SYNC_WRITES_ENABLED` | `false` | Envíos reales |
| `ERP_SYNC_REQUIRE_APPROVAL` | encendida | Aprobación previa al envío |

## Casos ya comprobados (repetir al retomar)

- **Factura FT-023-00000030 de L 18,400.00.**
  - **Líneas:** llega a SAP como dos líneas: grupo `02030105` con ISV 15 % por L 17,250.00 y grupo `02020601` exento por L 1,150.00.
  - **Fecha:** la fecha de contabilización es la que BR guarda al mediodía de Honduras: 2026-12-01.
- **Sin aprobación no sale nada.** Aprobar una vista previa vieja tampoco envía: hay que usar «Volver a armar».
- **Respuesta perdida.** Si la respuesta de un envío se pierde, el documento queda «Por verificar» y se recupera por código. ERP Sync lo recibe una sola vez.
- **Retención del 1 % sobre L 16,150 de subtotal.**
  - BR calcula L 161.50.
  - Si ERP Sync la calcula sobre el total con ISV, registra L 184.00. La retención queda «Requiere revisión» con la diferencia de L 22.50.
- **Pago.** Queda bloqueado con «Falta la cuenta bancaria de origen del pago.», porque BR no registra ese dato.
- **Contable desde la pantalla.** Puede anular el pago con motivo y restaurarlo. No puede anular una factura que ya llegó a SAP; solo marcarla «Corregir en SAP».

## Pendiente con Fabricio

1. **Ambiente:** ¿el ERP Sync de `192.168.10.82:3030` escribe en la sociedad SAP de producción? ¿Hay una sociedad de pruebas? Sin ella, `ERP_SYNC_WRITES_ENABLED` no se enciende.
2. **Moneda:** ¿cómo se envía una factura en USD? Hoy quedan bloqueadas.
3. **Cuenta SAP** de cada uno de los 220 grupos financieros.
4. **Retenciones:**
   - Asignación de grupos: RT01 → `07010201`, RT125 → `07010205` y RT15 → `07010102`. Falta definir RT10 (dividendos, ganancias de capital o no residentes) y RT25 (general o no residentes).
   - Base del porcentaje.
   - Retención de calidad.
5. **Impuestos:** ¿los códigos `ISV15`, `ISV18`, `ISV4` y `EXE` coinciden con los de SAP?
6. **Proyecto por línea**, que no tiene campo en la API, y endpoints para proyectos, activos fijos y traslados.

## Antes de activar en producción

1. Aplicar la migración `20261201000000_erp_sync.sql` **antes** de desplegar el código. Si no, fallan las pantallas de proveedores y grupos financieros, que ya leen `isLocal` y `sapAccountCode`.
2. Desplegar con la integración apagada y confirmar que BR funciona igual.
3. Cargar los datos maestros: origen de cada proveedor, cuenta SAP de cada grupo y grupo de las 5 retenciones en «Tipos de retención». Hoy las 5 están sin asignar.
4. Encender en modo validación (`ERP_SYNC_ENABLED=true` con las escrituras apagadas) y revisar el monitor.
5. Encender las escrituras solo con la sociedad de pruebas, y después hacer un piloto con un proyecto.

## Quedó bloqueado a propósito

| Caso | Motivo |
| --- | --- |
| Facturas y notas en USD | Falta la respuesta sobre la moneda. |
| Pagos | BR no registra la cuenta bancaria de origen (`transfer_account`). |
| Notas de crédito y conciliaciones de anticipos | Todavía no están conectadas a sus datos en BR. |
| Retención de calidad | Pendiente de definir. |

## Mejoras sugeridas, no hechas

- **Revalidar al aprobar.** Al aprobar, rearmar el documento en ese momento y avisar si la vista previa cambió, en lugar de detectarlo recién al enviar.
- **Modo validación.** No marcar «inicio de envío» cuando las escrituras están apagadas.
- **Indicadores SAP** en las pantallas de Facturas y Tesorería.

## Entorno de la demo (temporal)

La prueba en el navegador usó recursos que **no** forman parte del proyecto:

- un PostgreSQL 17 embebido en el puerto 54329, en la carpeta temporal de la sesión;
- la base `erp_sync_test_6278b215be73`;
- la app local en `localhost:3107`, con un usuario contable de prueba y las escrituras apagadas;
- un `.claude/launch.json` temporal en la raíz del repositorio principal.

Todo eso se puede borrar sin afectar la rama.
