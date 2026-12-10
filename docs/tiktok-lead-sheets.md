# Integración de Leads de TikTok

Este documento explica cómo conectar leads de formularios de TikTok al CRM a través de Google Sheets.

## Configuración en TikTok

1. En TikTok Ads Manager, configura tu formulario para que envíe leads a Google Sheets
2. TikTok creará automáticamente una hoja con los leads que llegan
3. Comparte la hoja de Google:
   - Abre la hoja en Google Sheets
   - Haz clic en "Compartir" (arriba a la derecha)
   - Cambia los permisos a "Cualquiera con el enlace" (Lector)
   - Copia la URL de la hoja

## Configuración en el CRM

1. Ve a **Ajustes → Formularios** en el CRM
2. En la sección "Conectar una hoja", llena los campos:
   - **URL de Google Sheets**: pega la URL de la hoja compartida
   - **Nombre**: dale un nombre descriptivo (ej. "TikTok Leads Agosto")
   - **Etiqueta**: opcionalmente, una etiqueta que se aplicará a todos los contactos (ej. "TikTok")
   - **Código de país**: el código del país por defecto (ej. "51" para Perú)
   - **Origen de los leads**: selecciona **TikTok**
   - **Repartir por round-robin**: marca esta opción si quieres asignar automáticamente los leads entre asesores

3. Haz clic en **"Probar conexión"** para verificar que la hoja se puede leer
4. Haz clic en **"Conectar y sync"** para guardar la configuración

## Campos que TikTok exporta

TikTok típicamente exporta estos campos a Google Sheets (en inglés):
- `lead id` (ID único del lead)
- `name` o `full name` (nombre completo)
- `phone number` o `phone` (teléfono, puede venir con o sin +51)
- `email` (correo electrónico)
- `created time` o `created at` (fecha de creación)
- `form` o `form name` (nombre del formulario)
- `campaign` o `campaign name` (nombre de la campaña)
- `ad` o `ad name` (nombre del anuncio)

El CRM reconoce automáticamente estos nombres de columnas tanto en inglés como en español.

## Diferencias con Meta Leads

Los leads de TikTok:
- **NO** crean registros en `meta_lead_links`
- **NO** envían eventos de conversión a Meta cuando cambian de etapa en el pipeline
- Se identifican con la etiqueta "TikTok Lead" en el sidebar del contacto
- Se marcan como "ID TikTok: [id]" en la nota del contacto

Todo lo demás funciona igual que los leads de Meta:
- Deduplicación por teléfono
- Creación de conversación
- Deal en la primera etapa del pipeline más antiguo
- Tags automáticos
- Asignación round-robin (si está activada)

## Sincronización

La sincronización ocurre automáticamente cada 60 segundos para hojas activas. También puedes:
- Hacer clic en **"Sincronizar ahora"** para forzar una sync manual
- Pausar la sync automática desmarcando "Sync automático"

## Verificación

Después de conectar la hoja:
1. Espera a que termine la primera sync (o haz clic en "Sincronizar ahora")
2. Ve a **Inbox** o **Contactos** para verificar que los nuevos leads aparecen
3. Abre un contacto y verifica que tenga:
   - La etiqueta "TikTok Lead" en el sidebar (si tiene un ID TikTok en la nota)
   - Una nota con "ID TikTok: [id]"
   - El tag que configuraste (si especificaste uno)
