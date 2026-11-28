# Branch Infrastructure & Network Failover Architecture — Kuta Hub

## 1. Executive Overview

During **The Kuta Sunset Outage** (18:30 WITA peak turnover), a thunderstorm severed Kuta Hub's primary fiber uplink (`WAN1`), forcing failover onto an unstable cellular backup (`WAN2`) suffering >400ms jitter, 18% packet loss, and connection flapping. Because Guest Wi-Fi was unthrottled, guest traffic saturated the narrow cellular link—starving POS/Kiosk payment transactions, Cloud Controller heartbeats, and branch IoT telemetry (`gw_kuta_01`).

This architecture remediates those failure modes through three core controls: strict Layer 2/3 segmentation across five **802.1Q VLANs**, sub-3-second **Dual-WAN failover with anti-flapping hysteresis**, and automated **QoS prioritization + emergency Guest Wi-Fi throttling (< 128 kbps)** during WAN2 operation.

## 2. Network Topology Design

```mermaid
flowchart TD
    subgraph External["External & Remote Infrastructure"]
        HQ["HQ (Renon)<br/>Core Booking DB & Monitoring"]
        CLOUD["Cloud Management & APIs<br/>Controller Heartbeats, Payment GW, Fleet Cloud"]
    end

    subgraph WAN["Dual-WAN Uplinks"]
        WAN1["WAN1: Primary Fiber ISP<br/>(Active Primary)"]
        WAN2["WAN2: Cellular 4G/5G Backup<br/>(Standby Failover)"]
    end

    subgraph KutaHub["Kuta Hub Branch Network"]
        GW["Dual-WAN Edge Gateway / Firewall<br/>(Failover, IPSec VPN, QoS, Inter-VLAN FW)"]
        SW["Managed L2/L3 Core Switch<br/>(802.1Q VLAN Tagging)"]
        AP["Enterprise Wireless APs<br/>(Multi-SSID: Staff & Guest)"]

        V10["VLAN 10: Management<br/>10.10.10.0/24<br/>(Gateway, Switch, AP Mgmt)"]
        V20["VLAN 20: POS & Kiosks<br/>10.10.20.0/24<br/>(Strict Isolation, DSCP EF Priority)"]
        V30["VLAN 30: Staff<br/>10.10.30.0/24<br/>(Workstations, Desk Printers, Local Ops)"]
        V40["VLAN 40: Fleet IoT & CCTV<br/>10.10.40.0/24<br/>(IoT Gateway gw_kuta_01, Yard IP CCTV)"]
        V50["VLAN 50: Guest Wi-Fi<br/>172.16.50.0/22<br/>(Client Isolation, 2 Mbps/client Cap)"]
    end

    %% Upstream Connections (WAN1 Primary / WAN2 Failover)
    HQ <-->|"Site-to-Site IPSec VPN (Primary)"| WAN1
    HQ <-.->|"Site-to-Site IPSec VPN (Failover)"| WAN2
    CLOUD <-->|"HTTPS / Payment API / Heartbeats"| WAN1
    CLOUD <-.->|"Failover Path"| WAN2

    WAN1 <--> GW
    WAN2 <--> GW

    %% Internal Kuta Hub Distribution
    GW <-->|"802.1Q Trunk (VLAN 10, 20, 30, 40, 50)"| SW
    SW -->|"Access Ports (VLAN 10)"| V10
    SW -->|"Access Ports (VLAN 20 - DSCP EF)"| V20
    SW -->|"Access Ports (VLAN 30 Wired)"| V30
    SW -->|"Access Ports (VLAN 40)"| V40
    SW -->|"802.1Q Trunk (VLAN 10 Mgmt, 30, 50)"| AP

    %% Wireless SSID Mapping from Access Points
    AP -.->|"SSID: ERB-Staff (VLAN 30)"| V30
    AP -.->|"SSID: ERB-Guest (VLAN 50 - Isolated)"| V50
```

### Key Connectivity Flows

- **Kuta Hub ↔ HQ (Renon):** Connects over a primary Site-to-Site IPSec VPN tunnel via `WAN1` (Fiber) to sync core booking databases and central monitoring; upon `WAN1` failure, Dead Peer Detection (DPD) and SD-WAN failover automatically re-establish the tunnel over `WAN2` (Cellular).
- **Kuta Hub ↔ Cloud Management:** Outbound TLS/HTTPS traffic for Cloud Controller heartbeats (Switch/AP health), Payment Gateway APIs (POS/Kiosks), and Fleet Telemetry sync routes primarily over `WAN1` and fails over to `WAN2` under strict QoS priority.
- **Internal 802.1Q Segmentation:** A single `802.1Q` trunk between the Edge Gateway and Core Switch isolates all five VLANs, while Access Point trunk ports prune VLAN 20 and VLAN 40 so Guest Wi-Fi clients can never reach payment terminals, IoT gateways, or management interfaces.

## 3. 802.1Q VLAN Matrix & Inter-VLAN Security Policy

### 3.1 VLAN Allocation, DHCP Scope & QoS Matrix

| VLAN ID & Name                 | Target Subnet      | Gateway IP    | DHCP Scope & Lease                                                                           | Priority / QoS (DSCP)                                                           | Security & Isolation Policy                                                                                                                  |
| :----------------------------- | :----------------- | :------------ | :------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **VLAN 10 (Management)**       | `10.10.10.0/24`    | `10.10.10.1`  | Static `10.10.10.2–.49` (GW, Switch, APs)<br/>DHCP Pool: `10.10.10.50–.100` (MAC-bound, 24h) | **Network Control**<br/>`DSCP CS6 (48)` / `CS3 (24)`                            | Strictly isolated. Accessible only from HQ Renon NOC (via IPSec VPN) and Cloud Controller heartbeats. DHCP Snooping enabled.                 |
| **VLAN 20 (POS & Kiosks)**     | `10.10.20.0/24`    | `10.10.20.1`  | Static/Reserved `10.10.20.10–.50` (POS/Kiosks)<br/>DHCP Pool: `10.10.20.51–.150` (24h)       | **Highest (Strict Priority)**<br/>`DSCP EF (46)`                                | Strict PCI-like isolation. Wired-only (pruned from Wi-Fi APs). Outbound allowlisted to Payment GW & HQ Booking API only.                     |
| **VLAN 30 (Staff)**            | `10.10.30.0/24`    | `10.10.30.1`  | Static `10.10.30.2–.30` (Printers, Ops)<br/>DHCP Pool: `10.10.30.50–.200` (8h)               | **Medium (Business)**<br/>`DSCP AF21 (18)`                                      | Office workstations, desk printers, and `ERB-Staff` WPA2/WPA3-Enterprise SSID. Isolated from POS, Mgmt, and Guest.                           |
| **VLAN 40 (Fleet IoT & CCTV)** | `10.10.40.0/24`    | `10.10.40.1`  | Static `10.10.40.10–.50` (`gw_kuta_01`, NVR, CCTV)<br/>DHCP Pool: `10.10.40.100–.200` (24h)  | **High (IoT Telemetry)**<br/>`DSCP AF31 (26)` _(IoT)_<br/>`Local-Only` _(CCTV)_ | **No public internet ingress** (zero port-forwarding/UPnP). Only `gw_kuta_01` has outbound TLS/MQTT access; IP CCTV restricted to local NVR. |
| **VLAN 50 (Guest Wi-Fi)**      | `172.16.50.0/22`\* | `172.16.50.1` | DHCP Pool: `172.16.50.10–172.16.51.250`<br/>(Short Lease: **2h** for high tourist turnover)  | **Lowest (Scavenger)**<br/>`DSCP CS1 (8)`                                       | L2 Client Isolation enabled on APs. Hard rate-limit **2 Mbps/client** on WAN1; throttled to **< 128 kbps** (or dropped) on WAN2.             |

> **\*Engineering Note — VLAN 50 CIDR Boundary Alignment:**
> Mathematically, a `/22` subnet mask (`255.255.252.0`) aligns on multiples of 4 in the third octet, meaning the canonical network address containing `172.16.50.0` is `172.16.48.0/22` (`172.16.48.0 – 172.16.51.255`, 1,022 usable hosts). On production firewalls/routers that enforce strict CIDR boundary alignment, `172.16.50.0/22` is normalized to `172.16.48.0/22` (or sized as `172.16.50.0/23`, providing 510 hosts across `.50.0 – .51.255`). Accordingly, the DHCP scope above terminates cleanly at `172.16.51.250` to avoid crossing the `.51.255` broadcast boundary.

### 3.2 Inter-VLAN Routing & Firewall Policy (Zero-Trust Default-Deny)

All Layer 3 inter-VLAN routing is terminated on the Dual-WAN Edge Gateway (Router-on-a-Stick / SVI) enforcing a stateful **Default-Deny** posture. Rules are evaluated top-down:

| Rule # | Source                      | Destination                                                   | Service / Port                               | Action             | Operational Purpose                                                                                    |
| :----- | :-------------------------- | :------------------------------------------------------------ | :------------------------------------------- | :----------------- | :----------------------------------------------------------------------------------------------------- |
| **1**  | `HQ Renon NOC (via VPN)`    | `VLAN 10 (Management)`                                        | `TCP/22 (SSH), TCP/443, UDP/161 (SNMPv3)`    | **ALLOW**          | Authorized remote administration and monitoring of Kuta Hub Gateway, Core Switch, and APs.             |
| **2**  | `VLAN 10 (Management)`      | `Cloud Controller`                                            | `TCP/443 (HTTPS), UDP/3478 (STUN/Heartbeat)` | **ALLOW**          | Keeps branch network devices online and visible to Cloud Management.                                   |
| **3**  | `VLAN 20 (POS & Kiosks)`    | `Payment GW Allowlist & HQ Booking API`                       | `TCP/443 (HTTPS)`                            | **ALLOW**          | Dedicated payment capture and booking reservation traffic (tagged `DSCP EF`).                          |
| **4**  | `VLAN 20, 30, 40`           | `Local Gateway (DNS/NTP)`                                     | `UDP/53, UDP/123`                            | **ALLOW**          | Internal name resolution and NTP time sync (critical for transaction logs and TLS certs).              |
| **5**  | `VLAN 30 (Staff)`           | `HQ Renon ERP (via VPN) & WAN Internet`                       | `TCP/443, TCP/80`                            | **ALLOW**          | Daily branch operations, customer check-in portals, and email/SaaS tools.                              |
| **6**  | `VLAN 40 (gw_kuta_01 only)` | `Fleet Telemetry Cloud / HQ Collector`                        | `TCP/8883 (MQTTS), TCP/443 (HTTPS)`          | **ALLOW**          | Outbound-only fleet telemetry reporting; Yard IP CCTV remains strictly local to the on-prem NVR.       |
| **7**  | `WAN1 / WAN2 (Public)`      | `VLAN 40 (Fleet IoT & CCTV)`                                  | `ANY`                                        | **DENY & LOG**     | Enforces strict **no public internet ingress** for IoT gateways and CCTV cameras.                      |
| **8**  | `VLAN 50 (Guest Wi-Fi)`     | `RFC1918 Private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)` | `ANY`                                        | **DENY & LOG**     | Prevents guests from reaching VLAN 10–40, Gateway admin UI, or HQ Renon over VPN.                      |
| **9**  | `VLAN 50 (Guest Wi-Fi)`     | `WAN Internet (Public Only)`                                  | `TCP/80, TCP/443, UDP/53`                    | **ALLOW (Shaped)** | Restricted guest browsing subject to 2 Mbps/client cap (WAN1) or < 128 kbps emergency throttle (WAN2). |
| **10** | `ANY VLAN`                  | `ANY VLAN`                                                    | `ANY`                                        | **DENY & LOG**     | Explicit **Default-Deny** catch-all; blocks all unauthorized east-west lateral movement.               |

## 4. Dual-WAN Failover, Anti-Flapping & Emergency Traffic Shaping

### 4.1 Multi-Target Health-Check & Sub-3-Second Failover Trigger

To prevent false failovers caused by a single unreachable external endpoint, the Edge Gateway continuously monitors **three independent tracking targets** bound strictly to `WAN1` via static host routes:

| Parameter                     | Configuration                                                                                                                               | Rationale                                                                                                                                                                             |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Health-Check Tracking IPs** | 1. `1.1.1.1` (Cloudflare Anycast)<br/>2. `8.8.8.8` (Google Public DNS)<br/>3. `203.0.113.10` _(HQ Renon IPSec Peer — RFC 5737 doc IP)_      | Multi-target diversity avoids false positives from a single probe target blip while verifying both public internet and HQ reachability.                                               |
| **Probe Method & Interval**   | ICMP Echo + TCP/443 synthetic check every **`500 ms`**                                                                                      | Fast enough to detect fiber cuts within 2 seconds without generating excessive control-plane overhead.                                                                                |
| **Probe Timeout**             | **`400 ms`** per probe                                                                                                                      | Prevents slow probes from overlapping into the next 500 ms interval.                                                                                                                  |
| **Quorum Failover Trigger**   | **`4` consecutive failed probes** across **>= 2 of 3 targets** _(OR SLA breach: packet loss >= `10%`, RTT > `150 ms`, or jitter > `50 ms`)_ | Detection time: `4 × 500 ms = 2.0 s`. Including routing-table switchover & IPSec DPD reconvergence (`~0.3–0.5 s`), total failover completes in **`2.3 – 2.5 seconds` (< 3.0 s SLA)**. |

### 4.2 Anti-Flapping & Failback Hysteresis

During _The Kuta Sunset Outage_, unstable link flapping caused repeated TCP resets and POS/Kiosk retry storms. This design enforces **asymmetric failover vs. failback**:

- **Fast Failover (`WAN1 -> WAN2`):** Triggers in **< 3 seconds** to protect live checkout transactions.
- **Dampened Failback (`WAN2 -> WAN1`):** Requires a strict **Hold-Down / Soak Timer of `60 seconds`** (`120` consecutive healthy probes at `500 ms`) on `WAN1` meeting all recovery SLAs (`packet loss < 1%`, `RTT < 50 ms`, `jitter < 15 ms`) across at least 2 of 3 targets before restoring primary routing.
- **Exponential Flapping Dampening:** If `WAN1` fails again within 5 minutes of failback, the hold-down timer doubles (`60s -> 120s -> 300s` max) and escalates an alert to HQ Renon NOC.
- **Stateful Session Draining:** On failback, new flows route immediately over `WAN1`, while active `VLAN 20` TLS payment sessions on `WAN2` are allowed to complete gracefully instead of being hard-reset mid-capture.

### 4.3 Automated WAN2 Emergency Traffic Shaping & Rule Logic

When the active default route switches to `WAN2` (Cellular Backup), the Edge Gateway automatically applies the **`WAN2_EMERGENCY_QOS`** profile and flushes existing `VLAN 50` connection-tracking states so ongoing guest downloads/streams release cellular bandwidth immediately.

#### Policy Rule Logic (Pseudocode / Gateway Automation)

```text
ON_EVENT(ACTIVE_UPLINK_CHANGE):
  IF active_uplink == "WAN2_CELLULAR":
    APPLY_QOS_PROFILE("WAN2_EMERGENCY_QOS")

    // Immediately terminate existing bulk guest flows (streaming, updates, downloads)
    FLUSH_CONNTRACK_STATES(src_vlan = 50)

    // Enforce < 128 kbps hard cap or full drop under severe cellular degradation
    IF wan2.packet_loss_pct > 10 OR wan2.jitter_ms > 200:
      SET_FIREWALL_RULE(src_vlan = 50, dst = WAN2, action = DROP, log = TRUE)
      ENABLE_CAPTIVE_NOTICE(vlan = 50, msg = "Guest Wi-Fi paused during branch network maintenance")
    ELSE:
      SET_TRAFFIC_SHAPER(src_vlan = 50, aggregate_cap = "64 kbps", per_client_cap = "16 kbps", dscp = CS1)

    // Protect revenue-critical POS/Kiosks, Network Control, and Fleet Telemetry
    SET_PRIORITY_QUEUE(src_vlan = 20, dscp = EF,  min_guaranteed_bw = "45%", strict_priority = TRUE)
    SET_PRIORITY_QUEUE(src_vlan = 10, dscp = CS6, min_guaranteed_bw = "15%", strict_priority = FALSE)
    SET_PRIORITY_QUEUE(src_vlan = 40, src_ip = "10.10.40.10/32" /* gw_kuta_01 */, dscp = AF31, min_guaranteed_bw = "15%")
    SET_FIREWALL_RULE(src_vlan = 40, src_group = "YARD_CCTV", dst = WAN2, action = DROP)
    SET_TRAFFIC_SHAPER(src_vlan = 30, dscp = AF21, max_bw_ceiling = "25%", block_categories = ["video", "social", "os_updates"])

    // Prevent IPSec + cellular packet fragmentation
    SET_TCP_MSS_CLAMP(interface = WAN2, mss = 1360)

  ELSE IF active_uplink == "WAN1_FIBER" AND wan1_holddown_passed(60s):
    RESTORE_QOS_PROFILE("WAN1_NORMAL_QOS")
    SET_TRAFFIC_SHAPER(src_vlan = 50, per_client_cap = "2 Mbps", dscp = CS1)
    DISABLE_CAPTIVE_NOTICE(vlan = 50)
```

#### Bandwidth Allocation Summary (WAN1 Normal vs. WAN2 Failover)

| Traffic Class                          | VLAN    | Normal Mode (`WAN1` Fiber)                     | Failover Mode (`WAN2` Cellular)                                                   |
| :------------------------------------- | :------ | :--------------------------------------------- | :-------------------------------------------------------------------------------- |
| **POS & Self-Service Kiosks**          | VLAN 20 | Strict Priority (`DSCP EF`), uncapped          | **Strict Priority (`DSCP EF`), 45% guaranteed min**                               |
| **Management & Controller Heartbeats** | VLAN 10 | Reserved (`DSCP CS6`), uncapped                | **15% guaranteed min** (VPN DPD + Cloud Heartbeats)                               |
| **Fleet IoT Telemetry (`gw_kuta_01`)** | VLAN 40 | High Priority (`DSCP AF31`); CCTV local-only   | **15% guaranteed min**; CCTV egress strictly blocked                              |
| **Staff Operations**                   | VLAN 30 | Standard (`DSCP AF21`)                         | **25% ceiling**; streaming & OS updates blocked                                   |
| **Guest Wi-Fi**                        | VLAN 50 | **2 Mbps/client** hard rate-limit (`DSCP CS1`) | **Throttled to 64 kbps aggregate (< 128 kbps)** or **HARD DROP** if WAN2 degraded |
