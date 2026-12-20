# Ayuda Manta

Mapa en vivo para coordinar la ayuda a los damnificados por las inundaciones en Manta:
dónde **falta** ayuda y dónde **ya llegó**. Creada por Rotary Club de Manta Spondylus y Rotaract Club de Umiña.

- Mapa real de Manta (OpenStreetMap, oscurecido; opcional: estilo oscuro de MapTiler con `VITE_MAPTILER_KEY`).
- Se avisa por sectores de ~130 m, y las zonas con aviso se pintan unidas y con forma suavizada.
- Se avisa qué **llegó** y qué **falta** (comida, agua, colchones, ropa, limpieza, medicinas). La hora se guarda sola.
- Filtros por tipo de ayuda, resumen del día y botón "Reportar aviso falso" (con 3 reportes el aviso se oculta).
- Buscador sobre el mapa con sugerencias mientras escribes (Photon, datos de OpenStreetMap), y botón de "usar mi ubicación".
- Responsiva: computadora y celular.

## Probarla en tu computadora

```bash
npm install
npm run dev
```

Sin Supabase funciona en **modo demostración** (los avisos se guardan solo en tu navegador).

## Conectar Supabase (datos compartidos)

1. En [supabase.com](https://supabase.com) crea un proyecto.
2. **SQL Editor → New query**: pega todo `supabase/schema.sql` y pulsa **Run**.
3. **Project Settings → API**: copia `Project URL` y la clave `anon public`.
4. Copia `.env.example` como `.env` y pega esos dos valores (para probar local).

## Subir a GitHub y Vercel

```bash
git remote add origin https://github.com/ashleesoledispa/ayuda-manta.git
git push -u origin main
```

En [vercel.com](https://vercel.com): **Add New → Project →** importa el repo (Vite se detecta solo) y en
**Environment Variables** agrega `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`. Pulsa **Deploy**.

## Notas

- La clave `anon` es pública por diseño: lo que protege los datos son las políticas RLS de `schema.sql`
  (se puede ver y enviar avisos; nadie puede editar ni borrar desde la página).
- Los avisos se muestran de los últimos 7 días.
- Los mapas de OpenStreetMap y Nominatim tienen límites de uso: si la página tiene mucho tráfico, crea una llave gratis en MapTiler y ponla en `VITE_MAPTILER_KEY`.
