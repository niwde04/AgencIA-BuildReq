# Grupos financieros secundarios por proyecto

## Configuración del piloto

Ejecutar `pnpm db:migrate-secondary-financial-groups` con la conexión del entorno que se está actualizando antes de arrancar esta versión. El comando aplica las tres migraciones en orden y puede repetirse. La primera ejecución fija la clasificación de las órdenes aprobadas o emitidas y de los documentos históricos a partir de los datos que conserva BuildReq en ese momento.

1. En **Grupos financieros**, comprobar el nivel 2 y el nivel 4 de los dos destinos. Si falta una variante, crearla manualmente eligiendo el nivel 2 y luego el nivel 4 de la matriz. Registrar la cuenta SAP correspondiente en cada ficha.
2. Editar el grupo que ya tienen los artículos. En **Grupo financiero secundario**, seleccionar el nivel 2 y el grupo de destino. Las combinaciones `0103 / 11030101` y `1103 / 11030101` son distintas en la matriz versionada.
3. En **Proyectos**, activar **Usar grupo financiero secundario** en los proyectos identificados para la compra centralizada. Todos comienzan con la opción desmarcada.
4. Comparar dos órdenes del mismo artículo, una por proyecto. Revisar ambas al aprobarlas, recibirlas, facturarlas y consultar las columnas de los reportes. En el detalle de la factura, abrir **Vista previa contable SAP** para comprobar grupo, impuesto y cuenta.

## Clasificación y vigencia

El proyecto de origen de cada línea y el grupo principal del artículo determinan el destino. Un proyecto marcado usa el secundario si está configurado. Los demás casos usan el principal. Un nivel 4 repetido cuya asignación de nivel 2 sea ambigua impide aprobar la orden e identifica el artículo que necesita corrección.

La aprobación o emisión fija los niveles y la identidad del grupo por línea. Una recepción vinculada, y su factura, heredan ese destino aunque se sustituya el artículo. Cambiar la configuración afecta a futuras aprobaciones. Desmarcar el proyecto o quitar el secundario permite detener el piloto conservando los documentos ya clasificados.

Las facturas del piloto se revisan en BuildReq. La vista previa identifica las variantes y los mapeos de cuenta SAP pendientes. Las compras que usan un grupo con secundario configurado o una variante nueva quedan en vista previa, tanto por obra como por proyecto marcado. El envío automático de sus facturas, retenciones y pagos a SAP queda bloqueado durante el piloto.

## Pruebas locales

`pnpm test:secondary-financial-groups:db` utiliza `SECONDARY_GROUPS_TEST_ADMIN_URL` de una instancia PostgreSQL local con permiso para crear bases desechables. El ensayo crea su propia base, instala las migraciones, aprueba órdenes, recibe y factura artículos, compara los datos de reportes y vista previa, y elimina la base de prueba al terminar.
