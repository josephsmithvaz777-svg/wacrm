# Fusión de Contactos Duplicados

## Descripción general

La funcionalidad de fusión de contactos permite combinar dos contactos duplicados en uno solo, preservando todos los datos importantes como conversaciones, deals, notas, etiquetas y, especialmente, **los IDs de Meta Lead** necesarios para el seguimiento de conversiones en Meta Ads.

## ¿Por qué es necesario?

### El problema

1. Un lead llena un **formulario Meta Instant Forms**
2. Se importa vía Google Sheets → crea **Contacto A** con `meta_lead_links` (ID Meta Lead)
3. La misma persona escribe por **WhatsApp desde otro número**
4. Se crea **Contacto B** (nuevo contacto, sin `meta_lead_links`)
5. El agente trabaja con Contacto B, mueve su deal a "Agendamiento"
6. ❌ **Problema:** Meta nunca recibe el evento de conversión porque Contacto B no tiene Meta Lead ID

### La solución

Fusionar Contacto B → Contacto A para:
- ✅ Mantener el Meta Lead ID original
- ✅ Combinar todas las conversaciones y deals
- ✅ Permitir que Meta reciba eventos de conversión correctamente

## Cómo usar la fusión

### Desde la interfaz (Inbox)

1. **Abre el contacto** que quieres mantener en el sidebar derecho de la bandeja de entrada

2. **Busca el botón de fusión** (ícono `⎇` GitMerge) sobre el avatar del contacto
   - Solo visible para usuarios con rol `agent+`
   - Solo visible para contactos que no son grupos de WhatsApp

3. **Haz clic en el botón** para abrir el diálogo de fusión

4. **Revisa los candidatos duplicados:**
   - La lista muestra contactos con nombre similar o creados en fechas cercanas (± 7 días)
   - Cada candidato tiene un **% de similitud** (nombre + proximidad temporal)
   - Los contactos con **badge "Meta Lead"** tienen ID de Meta asociado

5. **Selecciona el contacto duplicado** que quieres fusionar y eliminar

6. **Revisa el resumen de confirmación:**
   - **Contacto Principal** (se mantiene): el que estabas viendo
   - **Contacto Secundario** (se elimina): el que seleccionaste
   - Muestra si cada uno tiene Meta Lead ID

7. **Haz clic en "Confirmar fusión"**
   - La operación es irreversible
   - El contacto secundario será eliminado después de mover todo

8. **Resultado:**
   - Toast de éxito con resumen
   - El sidebar se actualiza automáticamente
   - Todas las conversaciones, deals, notas, tags, etc. ahora están en el contacto principal

## ¿Qué se fusiona?

La función mueve **todas** las relaciones del contacto secundario al primario:

| Tabla/Relación | Acción |
|---|---|
| `meta_lead_links` | Se mueven y deduplican (mismo Meta Lead ID solo una vez) |
| `conversations` | Se mueven todas (el histórico de chat se une) |
| `messages` | Se mueven automáticamente (via FK a conversations) |
| `deals` | Se mueven todos (oportunidades de venta) |
| `contact_tags` | Se mueven, eliminando duplicados (si ambos tenían la misma tag) |
| `contact_custom_values` | Se mueven, eliminando duplicados (mismos campos) |
| `contact_notes` | Se mueven todas |
| `lead_tasks` | Se mueven todas (tareas pendientes) |
| `google_sheet_lead_imports` | Se actualizan para apuntar al primario |
| **Teléfono secundario** | Si es diferente, se guarda en una nota antes de eliminar |

### Backfill de eventos Meta CRM

**Importante:** Después de la fusión, si el contacto primario ahora tiene `meta_lead_links` (heredados del secundario) **y** tiene deals activos con una etapa asignada, la función automáticamente:

1. Busca todos los deals del contacto primario
2. Para cada deal con `stage_id` definido:
   - Consulta el nombre de la etapa
   - Encola un evento Meta CRM con formato `event_id = lead_id:stage_id`
   - Usa `ON CONFLICT DO NOTHING` (si ya existe, no duplica)

Esto garantiza que **Meta reciba el evento de conversión** que se perdió cuando el deal se movió en el contacto que no tenía Meta Lead ID.

## Identificar contactos con Meta Lead ID

### Badge "Meta Lead" en el sidebar

Después de aplicar esta actualización, verás un pequeño badge azul **"Meta Lead"** bajo el nombre del contacto en el sidebar si ese contacto tiene uno o más IDs de Meta Lead asociados.

Esto te ayuda a:
- Identificar rápidamente qué contacto debes mantener como primario (el que tiene Meta Lead)
- Verificar después de la fusión que el ID se preservó correctamente

### En las notas del contacto

Los contactos importados desde Google Sheets (Meta Instant Forms) suelen tener una nota con el formato:

```
ID Meta: l:1234567890123456789
```

Este es el ID del lead en Meta. La fusión preserva estas notas.

## Permisos y seguridad

### ¿Quién puede fusionar contactos?

- Solo usuarios con rol **`agent`** o superior (`admin`, `owner`)
- **No pueden fusionar:** usuarios con rol `viewer`

### Restricciones de seguridad

- Ambos contactos **deben pertenecer a la misma cuenta** (multi-tenant)
- La función es `SECURITY DEFINER` pero verifica `is_account_member(account_id, 'agent')`
- La operación es **atómica** (si falla en algún paso, se hace rollback completo)
- No se pueden fusionar contactos de cuentas diferentes (retorna error)
- No se puede fusionar un contacto consigo mismo (retorna error)

## Migración de base de datos

### Archivo: `supabase/migrations/082_merge_contacts.sql`

Esta migración:
- Crea la función `merge_contacts(primary_id, secondary_id)`
- Es **idempotente** (seguro ejecutar varias veces)
- **No modifica datos existentes** (solo agrega la función)
- La fusión se ejecuta manualmente desde la UI, no automáticamente

### ⚠️ Instrucciones para aplicar

**NO aplicar directamente a producción sin revisar primero.**

#### Opción 1: Supabase CLI (recomendado)

```bash
# 1. Revisar la migración
cat supabase/migrations/082_merge_contacts.sql

# 2. Aplicar con Supabase CLI
supabase db push
```

#### Opción 2: Manual (SQL Editor)

```bash
# 1. Revisar la migración
cat supabase/migrations/082_merge_contacts.sql

# 2. Copiar el contenido y ejecutar en Supabase SQL Editor
# O desde psql:
psql $DATABASE_URL < supabase/migrations/082_merge_contacts.sql
```

#### Verificar que se aplicó correctamente

```sql
-- Verificar que la función existe
SELECT routine_name, routine_type
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name = 'merge_contacts';

-- Debería retornar:
-- routine_name   | routine_type
-- ---------------+-------------
-- merge_contacts | FUNCTION
```

## Ejemplos de uso

### Caso real: Anthony Neciosup

**Situación inicial:**

- **Contacto A:**
  - Nombre: Anthony Neciosup
  - Teléfono: +51987654321
  - Tiene `meta_lead_links` (ID Meta: l:1234...)
  - Tiene notas del formulario Meta
  - Sin conversación de WhatsApp

- **Contacto B:**
  - Nombre: Anthony Neciosup
  - Teléfono: +51912345678 (otro número)
  - **No** tiene `meta_lead_links`
  - Tiene conversación activa de WhatsApp
  - Tiene deal en etapa "Agendamiento"

**Pasos para fusionar:**

1. Abre **Contacto A** (el que tiene Meta Lead) en el sidebar
2. Haz clic en el botón `⎇` (fusión)
3. Busca "Anthony" o busca por fecha
4. Selecciona **Contacto B** de la lista
5. Verifica en el resumen:
   - Primario: Contacto A (mantiene) → badge "Meta Lead" ✓
   - Secundario: Contacto B (elimina) → sin badge
6. Confirma la fusión

**Resultado:**

- **Contacto A ahora tiene:**
  - Ambos teléfonos (el de B se guarda en notas)
  - La conversación de WhatsApp de B
  - El deal de B (en "Agendamiento")
  - El Meta Lead ID original
  - **Se encola evento Meta CRM** para "Agendamiento" → Meta aprende la conversión

- **Contacto B:** eliminado

## API programática

Si necesitas fusionar contactos desde código (ej: script de migración masiva):

### Endpoint: `POST /api/contacts/merge`

**Request:**

```json
{
  "primaryId": "uuid-del-contacto-principal",
  "secondaryId": "uuid-del-contacto-a-eliminar"
}
```

**Response exitoso (200):**

```json
{
  "success": true,
  "primary_id": "uuid-del-contacto-principal",
  "secondary_id": "uuid-del-contacto-eliminado",
  "moved": {
    "conversations": 2,
    "deals": 1,
    "notes": 3,
    "tags": 1,
    "custom_values": 0,
    "meta_lead_links": 1,
    "lead_tasks": 0,
    "lead_imports": 1
  }
}
```

**Response error (400/401/500):**

```json
{
  "success": false,
  "error": "Cannot merge contact with itself"
}
```

### Desde Postgres (service role)

```sql
SELECT public.merge_contacts(
  'uuid-del-contacto-principal',
  'uuid-del-contacto-a-eliminar'
);

-- Retorna JSON igual que el endpoint
```

## Tests

Los tests unitarios están en:
- `src/app/api/contacts/merge/route.test.ts`

Para ejecutar:

```bash
npm run test
```

Cubren:
- ✅ Autenticación (401 si no hay sesión)
- ✅ Validación de entrada (400 si UUIDs inválidos)
- ✅ Llamada RPC exitosa
- ✅ Manejo de errores de base de datos
- ✅ Manejo de errores de función (ej: mismo contacto)

## Troubleshooting

### "No se encontraron candidatos duplicados"

**Causas posibles:**
- No hay otros contactos con nombre similar
- No hay contactos creados en fechas cercanas (± 7 días)
- Todos los contactos están muy alejados en el tiempo

**Solución:** Usa la barra de búsqueda para buscar por nombre o teléfono manualmente.

### "Permission denied: requires agent role"

**Causa:** Tu usuario tiene rol `viewer` (solo lectura).

**Solución:** Un admin debe cambiar tu rol a `agent` o superior.

### "Cannot merge contact with itself"

**Causa:** Intentaste fusionar el mismo contacto (IDs idénticos).

**Solución:** Selecciona un contacto diferente.

### "Secondary contact not found or belongs to different account"

**Causas posibles:**
- El contacto secundario fue eliminado por otro usuario
- Los contactos pertenecen a cuentas diferentes (multi-tenant)

**Solución:** Verifica que ambos contactos existan y pertenezcan a la misma cuenta.

### El evento Meta CRM no se encoló después de la fusión

**Verifica:**

1. ¿El contacto primario tiene `meta_lead_links` después de la fusión?

```sql
SELECT * FROM meta_lead_links WHERE contact_id = 'uuid-del-primario';
```

2. ¿El deal tiene `stage_id` asignado?

```sql
SELECT id, stage_id FROM deals WHERE contact_id = 'uuid-del-primario';
```

3. ¿Se encoló el evento en `meta_crm_events`?

```sql
SELECT * FROM meta_crm_events
WHERE contact_id = 'uuid-del-primario'
ORDER BY created_at DESC;
```

Si el evento está en `status = 'pending'`, el cron de envío lo procesará pronto.

Si no hay evento, verifica que la etapa del deal tenga un nombre válido (no vacío).

## Preguntas frecuentes

### ¿Puedo deshacer una fusión?

**No.** La fusión es irreversible porque el contacto secundario se elimina de la base de datos.

Recomendación: **Siempre verifica el resumen de confirmación** antes de hacer clic en "Confirmar fusión".

### ¿Qué pasa con los archivos adjuntos y media?

Los archivos adjuntos en mensajes (`chat_media`) se preservan porque están vinculados a `messages`, y los mensajes se mueven con sus `conversations`.

### ¿Qué pasa si ambos contactos tienen Meta Lead IDs diferentes?

Ambos IDs se preservan. La tabla `meta_lead_links` permite múltiples filas por contacto, así que el contacto fusionado tendrá dos (o más) Meta Lead IDs asociados.

La función deduplica automáticamente si ambos contactos tenían **el mismo** Meta Lead ID (por `UNIQUE (account_id, meta_lead_id)`).

### ¿Se pueden fusionar contactos de grupos de WhatsApp?

No. El botón de fusión no aparece para grupos (`is_whatsapp_group = true`).

Los grupos tienen una estructura diferente y no deben fusionarse como contactos individuales.

### ¿Qué pasa con las asignaciones de agentes?

Las conversaciones y deals conservan su `assigned_agent_id` original después de la fusión.

Si quieres cambiar el agente asignado, hazlo manualmente después de la fusión.

## Contribuir

Si encuentras un bug o tienes una mejora sugerida:

1. Revisa los issues existentes en GitHub
2. Abre un nuevo issue con:
   - Descripción del problema
   - Pasos para reproducir
   - Screenshots si aplica
3. O envía un PR con la corrección/mejora

## Changelog

### v1.0.0 (Inicial)

- ✅ Función `merge_contacts()` en Postgres
- ✅ Endpoint `POST /api/contacts/merge`
- ✅ UI de búsqueda y selección de duplicados
- ✅ Integración en ContactSidebar con botón y badge
- ✅ Backfill automático de eventos Meta CRM
- ✅ Tests unitarios
- ✅ Documentación en español
