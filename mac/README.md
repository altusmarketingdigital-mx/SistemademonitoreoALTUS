# Widgets de ALTUS Monitor para Mac (macOS)

Todas las opciones consumen el endpoint en vivo `https://monitor.systemaltus.store/api/widget`.
Desde tu panel web (**Menú lateral → 🖥 Widget Mac**) puedes copiar o descargar cualquiera de estos widgets **ya pre-configurados con tu token**.

---

## Opción 1: Widget de Escritorio y Centro de Notificaciones (Scriptable · sin Xcode)
Funciona en **macOS (Sonoma/Sequoia), iPhone y iPad** en tamaños Pequeño, Mediano y Grande.

1. Instala **Scriptable** gratis desde el Mac App Store (y/o App Store en iPhone/iPad).
2. Entra a `https://monitor.systemaltus.store` → **🖥 Widget Mac** → clic en **Copiar código Scriptable**.
3. Abre Scriptable → **+** (nuevo script) → pega el código → nómbralo `ALTUS Monitor`.
4. En tu Mac: clic derecho en el **Escritorio** (o en la fecha/hora para abrir el Centro de Notificaciones) → **Editar widgets** → busca **Scriptable** → elige tamaño **Mediano** o **Grande** → clic derecho en el widget → **Editar Scriptable** → selecciona `ALTUS Monitor`.

---

## Opción 2: Indicador en vivo en la Barra de Menú de Mac (SwiftBar)
Muestra `● ALTUS` arriba junto al reloj de tu Mac (verde/ámbar/rojo) con menú desplegable de dominios caídos, alertas y próximos pagos.

1. Instala SwiftBar: `brew install --cask swiftbar` (o descárgalo de https://swiftbar.app).
2. En `https://monitor.systemaltus.store` → **🖥 Widget Mac** → clic en **Descargar altus-monitor.1m.sh**.
3. Muévelo a tu carpeta de plugins de SwiftBar y dale permiso de ejecución:
   ```bash
   chmod +x ~/SwiftBar/altus-monitor.1m.sh
   ```
4. Listo: se actualiza automáticamente cada 1 minuto.

---

## Opción 3: Web Widget / App en el Dock de Mac
- Abre `https://monitor.systemaltus.store` en **Safari en Mac** → menú **Archivo → Agregar al Dock** para tenerlo como app de escritorio de macOS con el icono ALTUS.
- O usa la URL compacta `/widget.html?token=<tu_token>` en apps de Web Widgets de macOS (como WidgetWall u Overview).

---

## Opción 4: Widget nativo Apple WidgetKit (Xcode)
En `ios/AltusWidget/` tienes la extensión nativa SwiftUI (`AltusWidget.swift`) configurada en `ios/project.yml` para macOS, iOS y iPadOS (`.systemSmall`, `.systemMedium`, `.systemLarge`).

```bash
cd ios
brew install xcodegen
xcodegen
open InfraMonitor.xcodeproj
```
Configura tu `ALTUS_WIDGET_TOKEN` en `AltusWidget/AltusWidget.swift` (o vía App Group) y compila el target `AltusWidget` en Xcode.
