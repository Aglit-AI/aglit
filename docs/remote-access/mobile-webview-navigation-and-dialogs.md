# Mobile WebView navigation and dialogs

The iOS shell opens the remote web app once per authenticated launch. Route changes inside the web app stay in that WebView; its route bridge updates native device and session state without changing the WebView source or reload key. Explicit external launches (notifications and deep links) can replace the source. Auth recovery can also reload it.

On narrow screens and in the native WebView, shared dialogs and anchored menus cover the full viewport. They provide a Back button and absorb backdrop pointer events until the tap ends, preventing a tap from opening a control underneath. Desktop width keeps the existing modal or anchored placement.

Recent chats displays a horizontal list of desktop preview thumbnails for devices the user can access. It reuses the employee selector preview renderer and refreshes the authorized device list when opened. Selecting one uses the existing employee route and session bootstrap path.

For validation, check a desktop-width modal/menu and chat page, then on a physical iPhone open Recent chats, switch employees, use Back, rotate the stream, and confirm internal page navigation leaves the WebView mounted.
