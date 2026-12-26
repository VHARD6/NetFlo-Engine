# NetFlo

> **Combine Wi-Fi, Ethernet, and phone USB tethering locally on Windows -- no cloud VPN, no account, no subscription.**

NetFlo fixes the Windows conflicts that keep Wi-Fi and USB tethering from working side-by-side, monitors live per-adapter speeds directly from the OS, and routes multi-connection downloads and uploads across your active connections in parallel.

---

## Honest Expectations: Per-Connection Aggregation vs. Single-Stream Bonding

NetFlo uses **local parallel per-connection aggregation** (via `IP_UNICAST_IF` socket binding), NOT a remote cloud VPN tunnel:

- **What speeds up:** Multi-connection traffic -- web browsers (HTTP/HTTPS), Steam/launcher HTTP downloads, download managers (IDM, aria2, curl parallel), and multi-part cloud uploads -- spreads separate connections across your Wi-Fi, Ethernet, and 5G/4G USB tether simultaneously.
- **What stays on one connection:** A single TCP stream (for example one monolithic file download over a single connection) cannot be split across two public IP addresses without a remote VPN server to reassemble packets.
- **Why local matters:** Zero cloud relays, zero monthly subscription, zero bandwidth caps on a third-party server, and your traffic goes straight to its destination.

---

## 100% Local & Auto-Revert Safety Guarantees

- **Zero cloud / zero telemetry:** Runs completely on your machine. No account, no login, no remote VPN server, no analytics.
- **System Proxy is OFF by default:** Never persisted as enabled across restarts.
- **Automatic cleanup:** Stopping NetFlo or closing the app clears Windows System Proxy (`WinINet`), stops Wintun if active, and reverts USB tether route metrics back to automatic.
- **One-click panic button:** **Restore Network Defaults** is always available in the sidebar and System Tray menu to immediately stop routing, clear System Proxy, and restore automatic interface metrics.
- **Non-invasive route metrics:** Route metric override (`9999` on USB tether) only activates while System Proxy is turned ON, so apps bypassing the proxy keep full direct 5G/tether bandwidth.

---

## What NetFlo Solves on Windows

1. **Windows Connection Manager (WCM):** Disables `fMinimizeConnections` so Windows stops turning off Wi-Fi when USB tethering or Ethernet connects.
2. **Weak Host Send Model:** Uses native `IP_UNICAST_IF` Winsock binding (via Koffi FFI to `ws2_32.dll`) so outbound sockets reliably exit through the intended adapter.
3. **Killer Network Prioritization Conflicts:** Detects active Intel/Killer services (`sc query type= service`) that can override per-socket binding at the NDIS layer and points you to the exact services to pause.
4. **USB Tethering / 5G Bottlenecks:** Measures link speed, MTU, IPv4/IPv6 metrics, ping, and direct per-adapter throughput to spot USB 2.0 RNDIS ceilings, carrier throttling, or asymmetric metrics.

---

## Features

### Clean, General-Public Experience
- **Simple / Advanced UI Toggle:** Opens in a clean Simple view with plain-English labels (`Combine My Internet`, `Combine Speed (Smart)`, `Backup Only`, `Low Ping (Gaming)`, `Big Downloads Only`) and hides power-user tools until you switch to Advanced.
- **Dismissible Quick Start Checklist:** 3-step first-run checklist guiding you through connecting 2+ networks, running a blocker check, and starting aggregation.
- **Persistent Settings:** Preferences (UI mode, dispatch mode, Meeting Shield, Auto-Turbo, excluded adapters, app rules, LAN gateway settings, floating speed pill) persist locally in `<userData>/settings.json`. `systemProxyActive` and `wintunActive` are intentionally never persisted.

### Live Speeds, Routing & Reliability
- **Zero-Subprocess OS Telemetry:** Reads interface byte counters directly via Windows `iphlpapi.dll` `GetIfEntry2`, displaying live `OS Total` and `Proxy` throughput graphs even before bonding starts.
- **Speed & Bottleneck Test ("Prove It"):** Tests each adapter individually and then runs a simultaneous parallel download test across working links to report combined Mbps, percentage gain vs. the fastest single link, and a one-click copyable summary.
- **Dispatch Modes:**
  - **Combine Speed (Smart / Weighted):** Smooth weighted round-robin based on observed adapter throughput or link speed so faster connections carry proportionally more flows.
  - **Equal Split (Round-Robin):** Alternates outbound connections evenly across active adapters.
  - **Backup Only (Failover):** Uses the primary connection and switches over if it drops.
  - **Low Ping (Gaming & Calls):** Spreads HTTP/HTTPS downloads while pinning recognized UDP game traffic to the lowest-latency adapter.
- **Anti-Disconnect Health Failover:** Automatically steers new connections away from any adapter failing 2 consecutive reachability checks (`No Internet` badge + user notice), preventing "connected to Wi-Fi with no internet" stalls.
- **Call Shield (Meeting Shield):** Automatically pins recognized Zoom, Teams, Google Meet, WebRTC, and Discord voice flows to the lowest-latency link.
- **Big Downloads Only (Auto-Turbo):** Keeps a secondary/tethered link on standby to save mobile data until demand passes your configured threshold.
- **Mobile Data Plan Caps:** Daily or Monthly quota limits per adapter (`2 GB (5G)`, `15 GB`, `Unlimited`, or custom) with remaining data display, warning threshold, and auto-disconnect on cap.

### Convenience & Power-User Tools
- **Dynamic System Tray Controls:** Live speed tooltip plus quick actions for Start/Stop, Mode selection, System Proxy toggle, Floating Speed Pill toggle, Restore Network Defaults, Open, and Quit.
- **Floating Speed Pill:** Optional compact always-on-top draggable mini speed readout (`268x44`) pinned to the bottom-right corner.
- **Active Routed Traffic & Single-App Setup:** In **Advanced -> LAN & Ecosystem**, view recently routed hosts/apps and copy ready-to-use HTTP/SOCKS5 proxy settings, Chrome/Edge `--proxy-server` flags, or `curl -x` commands without touching Windows System Proxy.
- **LAN Gateway & Download Manager Bridge:** Share bonded connections with local subnet devices (RFC1918 restricted by default) and expose a local IPC bridge.
- **Wintun Layer 3 TUN Device (Experimental):** Available under **Advanced -> LAN & Ecosystem**. Currently initializes the signed Wintun virtual adapter driver only; raw IP packet forwarding is not yet active. Use System Proxy or single-app proxy snippets for live aggregation.

---

## Tech Stack

- **Shell:** Electron 33 (Windows x64 / ARM64)
- **Frontend:** React 18, Vite, Tailwind CSS, Recharts
- **Native FFI:** Koffi (`ws2_32.dll`, `wininet.dll`, `iphlpapi.dll`)
- **Virtual Adapter:** Signed Wintun DLL (WireGuard / ZX2C4)
- **Packaging:** electron-builder (NSIS `.exe` installer)

---

## Building and Running

```powershell
# Install dependencies
npm install --legacy-peer-deps

# Run unit tests (builds main process first)
npm test

# Build main process and renderer
npm run build

# Start Electron app
npm run electron

# Repack local app.asar (after build)
npm run repack

# Build Windows NSIS installer
npm run dist:win
```

The installer is generated in `release/NetFlo Setup 0.1.0.exe`.

---

## Troubleshooting

- **Graphs move under `OS Total`, but `Proxy` stays near 0:** `System Proxy` is OFF (or the app uses UDP/QUIC/custom sockets that bypass HTTP/SOCKS proxies). Toggle `System Proxy` ON for browsers/HTTP apps, or use the single-app proxy snippets under **Advanced -> LAN & Ecosystem**.
- **One connection pulls far less than expected:** Click **Speed & Bottleneck Test** to inspect link speed (USB 2.0 RNDIS typically caps around 250-340 Mbps), MTU, IPv4/IPv6 metrics, and active Killer Network services.
- **App closed unexpectedly and browser has no internet:** Re-open NetFlo and click **Restore Network Defaults** (or toggle Windows Settings -> Network & internet -> Proxy -> Use a proxy server to Off). Under normal stop/exit, NetFlo clears this automatically.
- **Using a 5G handset over USB:** Disable mobile data saver if needed, prefer a USB 3.x port/data cable, and switch to **Combine Speed (Smart)** when Wi-Fi and 5G have very different speeds.

---

## License & Credits

- NetFlo: MIT License
- Wintun: Distributed under the Wintun binary license (WireGuard / Jason A. Donenfeld)
