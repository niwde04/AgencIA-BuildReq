# Plan para la retención de ISV del 15 % por artículo en demo

## Qué se validó el 8 de diciembre

Al revisar una factura, el equipo vio que con constancia de pagos a cuenta vigente solo podía escoger RT15, incluso para un artículo como cemento. Esto se observa entre 00:19:04 y 00:20:43. A partir de 00:47:30, Natiana y Edwin hablaron de quitar esa regla una vez que César confirmara los conceptos. Nuvia distinguió la retención de ISV, que depende del servicio facturado, de las retenciones de renta asociadas al proveedor. El equipo propuso una alerta obligatoria con revisión humana. El listado de artículos activos y el criterio definitivo quedaron para validación de César. [Transcripción de la reunión](https://docs.google.com/document/d/1hnIXFpGmGtatCdIyFB5yIdU8u47VnCf6fwEo_qdjW-I/edit?tab=t.qy4m02181jy)

## Punto de partida en demo

- **Artículo.** La casilla «Permite retención» guarda un permiso general. Las altas manuales e importadas lo traen activado por defecto. Ese permiso también determina qué líneas forman la base de otras retenciones, incluida RT01. [Pantalla de artículos](../client/src/pages/Articulos.tsx) · [Alta de artículos](../server/routers/articles.ts)
- **Proveedor.** La constancia de pagos a cuenta (CPC) vigente a la fecha de emisión deja RT15 como única opción disponible. El usuario debe agregarla. En una factura fiscal con política manual, base positiva y sin CPC vigente, el flujo actual exige RT01 del 1 % para avanzar. [Política de proveedor](../shared/supplier-documents.ts) · [Validación contable](../server/invoiceAccountingValidation.ts)
- **Cálculo.** Al agregar una retención a una línea, la pantalla propone el subtotal y el servidor aplica el porcentaje del catálogo a la base seleccionada. La reunión menciona el ISV causado, pero no documenta un ejemplo numérico aprobado. Antes de codificar el cálculo de RT15, pedir a César el monto esperado para un servicio de **L 1,000 de subtotal y L 150 de ISV** y el tratamiento de las líneas con otra tasa. [Factura](../client/src/pages/Facturas.tsx) · [Guardado de retenciones](../server/db.ts)

## Implementación propuesta en la rama demo

1. **Preparar el catálogo.** Presentar para validación los códigos activos por servicio. Distinguir los sujetos, los excluidos y los que dependen del concepto de la factura o del contrato, por ejemplo un código de «Otros gastos». Conservar la resolución de los dudosos como parte del listado. Usar códigos de artículo para aplicar la configuración y comprobar cuántos registros cambiarían antes de cargarla.
2. **Hacer explícita la marca del artículo.** Mostrar «Aplica retención de ISV del 15 %» en alta, edición, detalle, filtros y exportación. Usar un indicador específico para RT15 y mantener la configuración necesaria para las otras retenciones con una etiqueta diferenciada. Los artículos nuevos, incluidos los importados, empiezan con RT15 desmarcado. La carga inicial marca solo códigos aprobados. Evitar convertir en RT15 todos los permisos generales ya activos. Para los conceptos de revisión manual, mostrar la decisión pendiente y pedir la clasificación de esa línea.
3. **Evaluar cada línea de factura.** Determinar RT15 a partir del artículo facturado, la condición fiscal y el ISV efectivamente causado. Una línea exenta, exonerada o sin ISV queda fuera según el criterio discutido. La CPC conserva su función para la renta. Con o sin CPC, el mismo servicio en las mismas condiciones debe recibir el mismo tratamiento de ISV. Permitir la combinación con RT01 u otra retención de renta cuando las reglas vigentes lo indiquen, con el límite existente de dos retenciones distintas por línea.
4. **Exigir revisión humana.** Al seleccionar una línea sujeta, mostrar el código del artículo, base, tasa y monto propuesto. Al guardar las retenciones o intentar avanzar la factura, identificar cada línea pendiente y guiar al usuario para confirmar RT15. Mantener disponible la captura inicial del borrador. Al pasar a revisión, contabilidad o Tesorería, el servidor debe impedir que se complete una factura con una RT15 obligatoria faltante, duplicada o aplicada a otra línea. Una retención global o una RT01 no cubre una línea pendiente de RT15. Si el código RT15 está inactivo o falta, indicar qué configuración se debe corregir.
5. **Conservar la clasificación y conciliar las salidas.** Guardar la decisión y los importes por línea al confirmar la factura. Aplicar la nueva regla a borradores que entren al nuevo flujo y conservar los importes y comprobantes ya emitidos. En DMC, atribuir una RT15 con línea identificada a esa línea. Para retenciones históricas globales, mantener su tratamiento anterior. En DMC y en el Excel de Tesorería, reconocer RT15 por su código aun si su descripción dice «Retención 15%». Conciliar con el comprobante, el neto a pagar y el reporte SAR. [Detalle DMC](../shared/dmc-report.ts) · [Excel de Tesorería](../client/src/lib/treasury-payment-report.ts) · [Reporte SAR](../shared/retention-sar-report.ts)

## Pruebas de aceptación en demo

| Caso | Resultado esperado |
| --- | --- |
| Factura mixta con un alquiler aprobado y cemento, ambos gravados | Solo la línea de alquiler requiere RT15. El detalle DMC atribuye el importe a esa línea. |
| Mismo servicio sujeto con CPC vigente y con CPC ausente o vencida | El resultado de RT15 coincide. RT01 se valida por separado cuando corresponda. |
| Servicio marcado con línea exenta, exonerada o sin ISV causado | La línea no genera RT15. |
| Código genérico que requiere revisar el concepto | Se identifica la línea pendiente y el usuario resuelve su tratamiento antes de avanzar. |
| Factura con dos líneas sujetas y RT15 registrada solo en una | El sistema identifica la línea faltante al guardar retenciones o avanzar, tanto desde la pantalla como por la API. Un reintento conserva una sola RT15 por línea. |
| Alta manual, importación y reapertura de un documento histórico | Los nuevos artículos quedan desmarcados, el catálogo aprobado conserva su marca y los documentos históricos mantienen sus importes. |
| Ejemplo numérico aprobado por César | Factura, comprobante, DMC, Tesorería y SAR concilian con el importe esperado y el neto a pagar. |

La entrega funcional se prueba y se integra en `demo`. Para activar la regla se requiere el listado y el ejemplo de cálculo validados, además de identificar la base del entorno donde se realizará el piloto.
