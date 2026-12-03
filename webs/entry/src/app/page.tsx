"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  onSnapshot,
  runTransaction,
  increment,
} from "firebase/firestore";
import type { Html5Qrcode as Html5QrcodeClass } from "html5-qrcode";
import { db } from "@/lib/firebase";
import { EventData, Participant } from "@/types";
import Logo from "@/components/ui/Logo";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import {
  Camera,
  LogOut,
  Search,
  CheckCircle,
  AlertTriangle,
  XCircle,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import Link from "next/link";

const GATE_PASSKEY_STORAGE_KEY = "dotentry_gate_passkey";

export default function GateEntryPage() {
  const [passkey, setPasskey] = useState("");
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [event, setEvent] = useState<EventData | null>(null);
  const [error, setError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [actionBanner, setActionBanner] = useState("");

  // Scanner state
  const [isScanning, setIsScanning] = useState(false);
  const [scanResult, setScanResult] = useState<{
    status: "idle" | "success" | "duplicate" | "not_found";
    participant?: Participant;
    message?: string;
  }>({ status: "idle" });

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Participant[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [manualCheckInLoading, setManualCheckInLoading] = useState(false);

  const qrScannerRef = useRef<Html5QrcodeClass | null>(null);
  const html5QrcodeCtorRef = useRef<typeof Html5QrcodeClass | null>(null);
  const scannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventIdRef = useRef<string | null>(null);
  const scannerId = "qr-reader-container";

  useEffect(() => {
    eventIdRef.current = event?.id ?? null;
  }, [event?.id]);

  // Preload html5-qrcode on mount without blocking SSR
  useEffect(() => {
    let mounted = true;
    import("html5-qrcode")
      .then((mod) => {
        if (mounted) {
          html5QrcodeCtorRef.current = mod.Html5Qrcode;
        }
      })
      .catch((err) => {
        console.error("Failed to load QR scanner module:", err);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const stopCameraHardware = useCallback(async () => {
    if (scannerTimerRef.current) {
      clearTimeout(scannerTimerRef.current);
      scannerTimerRef.current = null;
    }
    if (qrScannerRef.current) {
      const instance = qrScannerRef.current;
      qrScannerRef.current = null;
      try {
        await instance.stop();
      } catch (err) {
        console.error("Scanner stop error:", err);
      }
    }
  }, []);

  const stopScanner = useCallback(async () => {
    await stopCameraHardware();
    setIsScanning(false);
  }, [stopCameraHardware]);

  const handleLogout = useCallback(
    (message = "") => {
      void stopScanner();
      setIsLoggedIn(false);
      setEvent(null);
      setSearchResults([]);
      setSearchQuery("");
      setScanResult({ status: "idle" });
      setActionBanner("");
      try {
        localStorage.removeItem(GATE_PASSKEY_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      setPasskey("");
      if (message) {
        setError(message);
      }
    },
    [stopScanner]
  );

  // Lookup helper supporting uppercase normalized passkeys (with fallback for legacy codes)
  const findEventByPasskey = useCallback(async (rawCode: string): Promise<EventData | null> => {
    const trimmed = rawCode.trim();
    const upper = trimmed.toUpperCase();

    const qUpper = query(collection(db, "events"), where("accessCode", "==", upper));
    const upperSnap = await getDocs(qUpper);
    if (!upperSnap.empty) {
      const d = upperSnap.docs[0];
      return { id: d.id, ...d.data() } as EventData;
    }

    if (trimmed !== upper) {
      const qExact = query(collection(db, "events"), where("accessCode", "==", trimmed));
      const exactSnap = await getDocs(qExact);
      if (!exactSnap.empty) {
        const d = exactSnap.docs[0];
        return { id: d.id, ...d.data() } as EventData;
      }
    }

    return null;
  }, []);

  // 1. Passkey Login Handler
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = passkey.trim().toUpperCase();
    if (!normalized) return;

    setError("");
    setLoginLoading(true);

    try {
      const eventData = await findEventByPasskey(passkey);

      if (!eventData) {
        setError("ACCESS DENIED: INVALID GATE PASSKEY");
        return;
      }

      if (eventData.status !== "active") {
        setError("SESSION LOCKED: EVENT IS CURRENTLY PAUSED");
        return;
      }

      setPasskey(eventData.accessCode);
      setEvent(eventData);
      setIsLoggedIn(true);

      try {
        localStorage.setItem(GATE_PASSKEY_STORAGE_KEY, eventData.accessCode);
      } catch {
        // Ignore storage errors
      }
    } catch (err: unknown) {
      console.error(err);
      setError("SYSTEM FAULT: DATABASE HANDSHAKE FAILED");
    } finally {
      setLoginLoading(false);
    }
  };

  // Auto-login if saved session exists
  useEffect(() => {
    let active = true;
    const autoLogin = async () => {
      let savedPasskey: string | null = null;
      try {
        savedPasskey = localStorage.getItem(GATE_PASSKEY_STORAGE_KEY);
      } catch {
        savedPasskey = null;
      }
      if (!savedPasskey) return;

      try {
        const eventData = await findEventByPasskey(savedPasskey);
        if (!active) return;
        if (eventData && eventData.status === "active") {
          setPasskey(eventData.accessCode);
          setEvent(eventData);
          setIsLoggedIn(true);
        } else {
          try {
            localStorage.removeItem(GATE_PASSKEY_STORAGE_KEY);
          } catch {
            // Ignore storage errors
          }
        }
      } catch (e) {
        console.error("Auto login error", e);
      }
    };

    void autoLogin();
    return () => {
      active = false;
    };
  }, [findEventByPasskey]);

  // 2. Real-time Status listener (Kick out if paused or deleted)
  useEffect(() => {
    if (!isLoggedIn || !event?.id) return;

    const unsub = onSnapshot(doc(db, "events", event.id), (docSnap) => {
      if (!docSnap.exists()) {
        handleLogout("SYSTEM RESET: EVENT DELETED BY ADMINISTRATOR");
      } else {
        const data = docSnap.data();
        if (data && data.status !== "active") {
          handleLogout("SESSION SUSPENDED: EVENT PAUSED BY ADMINISTRATOR");
        } else if (data) {
          const nextEvent = { id: docSnap.id, ...data } as EventData;
          if (nextEvent.participantsCount > 0 && nextEvent.checkedInCount >= nextEvent.participantsCount) {
            void stopScanner();
          }
          setEvent(nextEvent);
        }
      }
    });

    return () => unsub();
  }, [isLoggedIn, event?.id, handleLogout, stopScanner]);

  const isAllCheckedIn = Boolean(
    event && event.participantsCount > 0 && event.checkedInCount >= event.participantsCount
  );

  // Clean up hardware camera stream on unmount
  useEffect(() => {
    return () => {
      void stopCameraHardware();
    };
  }, [stopCameraHardware]);

  const handleScanSuccess = useCallback(
    async (decodedText: string) => {
      await stopScanner();
      const activeEventId = eventIdRef.current;
      if (!activeEventId) return;

      setScanResult({ status: "idle" });
      setActionBanner("");
      try {
        const q = query(
          collection(db, "events", activeEventId, "participants"),
          where("row_id", "==", decodedText.trim())
        );
        const querySnapshot = await getDocs(q);

        if (querySnapshot.empty) {
          setScanResult({
            status: "not_found",
            message: `UNREGISTERED PASS ID: "${decodedText}"`,
          });
          return;
        }

        const participantDoc = querySnapshot.docs[0];
        const pData = { id: participantDoc.id, ...participantDoc.data() } as Participant;

        if (pData.checkedIn) {
          setScanResult({
            status: "duplicate",
            participant: pData,
            message: `CHECKED-IN AT ${new Date(pData.checkInTime || 0).toLocaleTimeString()}`,
          });
        } else {
          setScanResult({
            status: "success",
            participant: pData,
            message: "VALID CREDENTIALS DETECTED",
          });
        }
      } catch (err: unknown) {
        console.error(err);
        setScanResult({
          status: "not_found",
          message: "NETWORK TIME-OUT: DATABASE QUERY FAULT",
        });
      }
    },
    [stopScanner]
  );

  // 3. QR Scanner Lifecycle
  const startScanner = useCallback(async () => {
    let QrCtor = html5QrcodeCtorRef.current;
    if (!QrCtor) {
      try {
        const mod = await import("html5-qrcode");
        QrCtor = mod.Html5Qrcode;
        html5QrcodeCtorRef.current = QrCtor;
      } catch {
        setActionBanner("QR Engine failed to load. Refresh and verify camera permissions.");
        return;
      }
    }

    setActionBanner("");
    setScanResult({ status: "idle" });
    setIsScanning(true);

    if (scannerTimerRef.current) {
      clearTimeout(scannerTimerRef.current);
    }

    scannerTimerRef.current = setTimeout(async () => {
      const container = document.getElementById(scannerId);
      if (!container || !QrCtor) {
        setIsScanning(false);
        return;
      }

      try {
        const scanner = new QrCtor(scannerId);
        qrScannerRef.current = scanner;

        await scanner.start(
          { facingMode: "environment" },
          {
            fps: 15,
            qrbox: (width: number, height: number) => {
              const size = Math.min(width, height) * 0.75;
              return { width: size, height: size };
            },
          },
          (decodedText: string) => {
            void handleScanSuccess(decodedText);
          },
          () => {
            // Silently swallow per-frame decode misses
          }
        );
      } catch (err) {
        console.error("Scanner start error:", err);
        qrScannerRef.current = null;
        setActionBanner("CAMERA OFFLINE: VERIFY HARDWARE PERMISSIONS");
        setIsScanning(false);
      }
    }, 180);
  }, [handleScanSuccess]);

  // 4. Transactional Check-In action (prevents duplicate counter increments across concurrent gates)
  const confirmCheckIn = async (participant: Participant, resumeScanner = true) => {
    if (!event || !participant.id) return;

    setManualCheckInLoading(true);
    setActionBanner("");
    try {
      const participantRef = doc(db, "events", event.id, "participants", participant.id);
      const eventRef = doc(db, "events", event.id);
      const now = Date.now();

      const outcome = await runTransaction(db, async (tx) => {
        const pSnap = await tx.get(participantRef);
        if (!pSnap.exists()) {
          return { status: "missing" as const };
        }
        const current = pSnap.data() as Participant;
        if (current.checkedIn) {
          return {
            status: "already_checked_in" as const,
            checkInTime: current.checkInTime || now,
          };
        }

        tx.update(participantRef, {
          checkedIn: true,
          checkInTime: now,
        });
        tx.update(eventRef, {
          checkedInCount: increment(1),
        });
        return { status: "checked_in" as const, checkInTime: now };
      });

      if (outcome.status === "missing") {
        setScanResult({
          status: "not_found",
          message: "PARTICIPANT RECORD NO LONGER EXISTS",
        });
        return;
      }

      // Sync searchResults UI immediately
      setSearchResults((prev) =>
        prev.map((item) =>
          item.id === participant.id
            ? { ...item, checkedIn: true, checkInTime: outcome.checkInTime }
            : item
        )
      );

      if (outcome.status === "already_checked_in") {
        setScanResult({
          status: "duplicate",
          participant: { ...participant, checkedIn: true, checkInTime: outcome.checkInTime },
          message: `ALREADY CHECKED-IN AT ${new Date(outcome.checkInTime).toLocaleTimeString()}`,
        });
        return;
      }

      setScanResult({ status: "idle" });
      if (resumeScanner) {
        void startScanner();
      }
    } catch (err) {
      console.error("Check-in error:", err);
      setActionBanner("DB UPDATE FAILED. PLEASE TRY AGAIN.");
    } finally {
      setManualCheckInLoading(false);
    }
  };

  // 5. Manual Search Handler
  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim() || !event) return;

    setSearchLoading(true);
    setActionBanner("");
    try {
      const participantsRef = collection(db, "events", event.id, "participants");
      const snap = await getDocs(participantsRef);

      const searchLower = searchQuery.toLowerCase().trim();
      const results: Participant[] = [];

      snap.forEach((docSnap) => {
        const data = docSnap.data() as Participant;
        if (
          data.row_id.toString().toLowerCase().includes(searchLower) ||
          data.name.toLowerCase().includes(searchLower)
        ) {
          results.push({ id: docSnap.id, ...data });
        }
      });

      setSearchResults(results);
    } catch (err) {
      console.error("Search error:", err);
      setActionBanner("SEARCH FAILED: UNABLE TO QUERY REGISTRY");
    } finally {
      setSearchLoading(false);
    }
  };

  const handleCopyAccessCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setActionBanner(`Passcode: ${code}`);
    }
  };

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-4 relative">
      {/* 1. FUTURISTIC TERMINAL LOGIN VIEW */}
      {!isLoggedIn && (
        <div className="w-full max-w-lg flex flex-col gap-6 animate-fade-in">
          <Card className="w-full border-brand-primary/20 bg-navy-950/60 relative overflow-hidden" heavy>
            <div className="absolute top-0 left-0 w-8 h-8 border-l-2 border-t-2 border-brand-accent/50" />
            <div className="absolute top-0 right-0 w-8 h-8 border-r-2 border-t-2 border-brand-accent/50" />
            <div className="absolute bottom-0 left-0 w-8 h-8 border-l-2 border-b-2 border-brand-accent/50" />
            <div className="absolute bottom-0 right-0 w-8 h-8 border-r-2 border-b-2 border-brand-accent/50" />

            <div className="flex flex-col items-center gap-8 py-4 px-2">
              <Logo size="lg" />

              <div className="text-center">
                <h2 className="text-lg font-mono font-black tracking-widest text-brand-accent uppercase glow-text-cyan">
                  VALIDATION GATEWAY
                </h2>
                <p className="text-xs text-text-secondary font-medium tracking-wide mt-1.5 max-w-sm mx-auto">
                  Authorized gate scanner node. Input unique session access passkey.
                </p>
              </div>

              <form onSubmit={handleLogin} className="w-full flex flex-col gap-6">
                <div className="relative">
                  <Terminal className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-brand-accent/40" />
                  <input
                    type="password"
                    placeholder="PASSKEY"
                    id="gate-passkey-field"
                    value={passkey}
                    onChange={(e) => setPasskey(e.target.value.toUpperCase())}
                    maxLength={16}
                    autoComplete="off"
                    className="w-full bg-navy-950/80 border border-white/10 rounded-xl py-4.5 pl-12 pr-4 text-center tracking-[0.25em] text-brand-accent font-mono text-xl uppercase font-bold focus:border-brand-accent focus:ring-1 focus:ring-brand-accent/40 focus:outline-none glow-shadow"
                    required
                  />
                </div>

                {error && (
                  <div className="flex items-center gap-3 p-4 rounded-xl bg-red-950/40 border border-red-500/25 text-red-400 text-xs font-mono font-bold tracking-wide">
                    <span className="h-2 w-2 rounded-full bg-red-500 animate-ping shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <Button type="submit" isLoading={loginLoading} className="w-full py-4 text-sm font-mono tracking-widest uppercase">
                  UNLOCK VALIDATOR &rarr;
                </Button>
              </form>
            </div>
          </Card>

          <div className="flex flex-col items-center gap-4 text-center">
            <Link href="/admin">
              <span className="inline-flex items-center justify-center gap-1.5 text-[10px] font-mono font-bold text-brand-accent uppercase tracking-widest bg-brand-primary/10 hover:bg-brand-primary/20 border border-brand-primary/30 rounded-lg px-3.5 py-1.5 transition-colors cursor-pointer glow-shadow">
                Admin Console
              </span>
            </Link>

            <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-text-muted leading-relaxed">
              Developed by{" "}
              <a
                href="https://www.dotfreelancer.in/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-primary font-bold hover:underline"
              >
                dotfreelancer.in
              </a>
            </div>
          </div>
        </div>
      )}

      {/* 2. PREMIUM GATE SCANNER DASHBOARD SCREEN */}
      {isLoggedIn && event && (
        <div className="w-full max-w-5xl flex flex-col gap-6">
          <Card className="relative border-white/5 bg-navy-950/40 backdrop-blur-xl flex flex-col md:flex-row md:items-center justify-between gap-6 overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-brand-primary/40 to-transparent" />

            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-mono font-bold text-brand-accent bg-brand-primary/20 border border-brand-primary/30 px-2 py-0.5 rounded-md uppercase tracking-widest">
                  Active Gate node
                </span>
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              </div>
              <h1 className="text-2xl md:text-3xl font-mono font-black text-white mt-2 tracking-tight">
                {event.name}
              </h1>
              <p className="text-xs text-text-secondary mt-1 font-mono">
                PASSKEY:{" "}
                <button
                  type="button"
                  onClick={() => void handleCopyAccessCode(event.accessCode)}
                  className="text-brand-accent font-bold tracking-wider hover:text-brand-primary cursor-pointer transition-colors bg-transparent border-none p-0"
                  title="Click to copy passcode"
                >
                  {copiedCode ? `${event.accessCode} (COPIED)` : event.accessCode}
                </button>
              </p>
            </div>

            <div className="flex items-center gap-5">
              <div className="text-right">
                <span className="text-[10px] font-mono font-bold text-text-secondary uppercase tracking-widest block">
                  Scanned Progress
                </span>
                <div className="text-3xl font-mono font-bold text-brand-accent glow-text-cyan mt-1">
                  {event.checkedInCount} <span className="text-text-muted text-lg">/ {event.participantsCount}</span>
                </div>
                <div className="w-32 bg-navy-800/80 h-2 rounded-full overflow-hidden mt-2 ml-auto border border-white/5">
                  <div
                    className="bg-gradient-to-r from-brand-primary to-brand-accent h-full transition-all duration-500 ease-out"
                    style={{
                      width: `${Math.min(
                        100,
                        (event.checkedInCount / Math.max(1, event.participantsCount)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleLogout()}
                className="p-3 rounded-xl border-white/10 text-text-secondary hover:text-white"
                aria-label="Logout"
              >
                <LogOut className="h-4.5 w-4.5" />
              </Button>
            </div>
          </Card>

          {actionBanner && (
            <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-red-950/40 border border-red-500/25 text-red-300 text-xs font-mono">
              <span>{actionBanner}</span>
              <button
                type="button"
                onClick={() => setActionBanner("")}
                className="text-red-400 hover:text-white cursor-pointer bg-transparent border-none text-xs font-bold"
              >
                DISMISS
              </button>
            </div>
          )}

          {isAllCheckedIn ? (
            <Card className="flex flex-col items-center justify-center min-h-[420px] relative overflow-hidden bg-navy-950/60 border-emerald-500/10 glow-shadow-success py-12 px-6 text-center animate-fade-in" heavy>
              <div className="absolute top-0 left-0 w-full h-[1.5px] bg-gradient-to-r from-transparent via-emerald-500/40 to-transparent" />

              <div className="h-20 w-20 bg-emerald-500/10 border border-emerald-500/25 rounded-full flex items-center justify-center text-emerald-400 mb-6 animate-pulse">
                <ShieldCheck className="h-12 w-12" />
              </div>

              <span className="text-[10px] font-mono text-emerald-400 uppercase tracking-[0.25em] font-black bg-emerald-950/80 border border-emerald-500/20 px-4 py-1.5 rounded-full mb-3">
                CHECK-IN COMPLETE
              </span>

              <h2 className="text-3xl md:text-4xl font-mono font-black text-white tracking-tight max-w-lg mb-3">
                EVERYONE HAS CHECKED IN!
              </h2>

              <p className="text-xs md:text-sm text-text-secondary max-w-md mx-auto leading-relaxed mb-8">
                All <strong className="text-white font-mono">{event.participantsCount}</strong> registered participants have successfully passed validation. The scanner has been paused.
              </p>

              <div className="p-4 bg-navy-900/50 border border-white/5 rounded-2xl max-w-sm w-full flex items-center justify-around gap-6">
                <div>
                  <span className="text-[9px] font-mono text-text-muted uppercase tracking-widest block">Scanned</span>
                  <span className="text-2xl font-mono font-bold text-white mt-1 block">{event.checkedInCount}</span>
                </div>
                <div className="h-8 w-px bg-white/10" />
                <div>
                  <span className="text-[9px] font-mono text-text-muted uppercase tracking-widest block">Total Guests</span>
                  <span className="text-2xl font-mono font-bold text-white mt-1 block">{event.participantsCount}</span>
                </div>
                <div className="h-8 w-px bg-white/10" />
                <div>
                  <span className="text-[9px] font-mono text-text-muted uppercase tracking-widest block">Completion</span>
                  <span className="text-2xl font-mono font-bold text-emerald-400 mt-1 block">100%</span>
                </div>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Left Box: Cyber Scanning HUD screen */}
              <div className="lg:col-span-7 flex flex-col">
                <Card className="flex-1 flex flex-col items-center justify-center min-h-[420px] relative overflow-hidden bg-navy-950/60 border-white/5 glow-shadow" heavy>
                  {isScanning && (
                    <>
                      <div className="absolute top-6 left-6 w-10 h-10 border-l-4 border-t-4 border-brand-accent rounded-tl-lg z-20 pointer-events-none" />
                      <div className="absolute top-6 right-6 w-10 h-10 border-r-4 border-t-4 border-brand-accent rounded-tr-lg z-20 pointer-events-none" />
                      <div className="absolute bottom-6 left-6 w-10 h-10 border-l-4 border-b-4 border-brand-accent rounded-bl-lg z-20 pointer-events-none" />
                      <div className="absolute bottom-6 right-6 w-10 h-10 border-r-4 border-b-4 border-brand-accent rounded-br-lg z-20 pointer-events-none" />
                      <div className="absolute left-6 right-6 h-1 bg-brand-accent/70 shadow-[0_0_15px_#00F0FF] animate-scan-line z-20 pointer-events-none" />
                      <div className="absolute bottom-10 left-0 right-0 text-center z-20 pointer-events-none animate-pulse">
                        <span className="text-[10px] font-mono font-bold tracking-[0.2em] text-brand-accent bg-navy-950/80 px-4 py-1.5 rounded-full border border-brand-accent/30">
                          ALIGN TICKET QR IN FRAME
                        </span>
                      </div>
                    </>
                  )}

                  {!isScanning && scanResult.status === "idle" && (
                    <div className="flex flex-col items-center text-center p-8 gap-5 z-10">
                      <div className="h-20 w-20 bg-brand-primary/10 border border-brand-primary/25 rounded-2xl flex items-center justify-center text-brand-primary glow-glow transition-all duration-300 hover:scale-105">
                        <Camera className="h-10 w-10" />
                      </div>
                      <div>
                        <h3 className="font-mono text-white text-lg font-bold tracking-wider uppercase">QR SCANNER OFFLINE</h3>
                        <p className="text-xs text-text-secondary max-w-[240px] mx-auto mt-2 leading-relaxed">
                          Camera lens is offline. Click button below to mount decoder.
                        </p>
                      </div>
                      <Button onClick={() => void startScanner()} className="font-mono text-xs tracking-widest px-6 py-3 uppercase">
                        INITIALIZE SCANNER
                      </Button>
                    </div>
                  )}

                  {isScanning && (
                    <div className="w-full h-full flex flex-col items-center justify-center p-4 z-10 gap-5">
                      <div
                        id={scannerId}
                        className="w-full max-w-[340px] aspect-square rounded-2xl overflow-hidden border border-white/10 bg-black/40 shadow-inner"
                      />
                      <Button variant="danger" size="sm" onClick={() => void stopScanner()} className="font-mono text-xs uppercase tracking-widest px-5 py-2.5">
                        DISABLE CAMERA
                      </Button>
                    </div>
                  )}

                  {scanResult.status === "success" && scanResult.participant && (
                    <div className="absolute inset-0 bg-navy-950/95 flex flex-col items-center justify-center p-8 text-center z-30 glow-shadow-success animate-fade-in border border-emerald-500/20">
                      <div className="h-16 w-16 bg-emerald-500/10 border border-emerald-500/35 rounded-full flex items-center justify-center text-emerald-400 mb-4 animate-bounce">
                        <CheckCircle className="h-9 w-9" />
                      </div>
                      <span className="text-[10px] font-mono text-emerald-400 uppercase tracking-[0.25em] font-black bg-emerald-950 border border-emerald-500/30 px-3 py-1 rounded-md mb-2">
                        PASS VERIFIED
                      </span>
                      <h2 className="text-2xl md:text-3xl font-mono font-black text-white tracking-tight mb-1">
                        {scanResult.participant.name}
                      </h2>
                      <p className="text-xs text-text-secondary font-mono tracking-widest uppercase mb-8">
                        TICKET ID: <span className="text-brand-accent">{scanResult.participant.row_id}</span>
                      </p>

                      <div className="flex gap-4 w-full max-w-xs justify-center">
                        <Button variant="secondary" size="sm" onClick={() => void startScanner()} className="w-28 font-mono text-xs uppercase">
                          Skip
                        </Button>
                        <Button
                          variant="success"
                          size="sm"
                          isLoading={manualCheckInLoading}
                          onClick={() => void confirmCheckIn(scanResult.participant!, true)}
                          className="w-28 font-mono text-xs uppercase glow-shadow"
                        >
                          Check In
                        </Button>
                      </div>
                    </div>
                  )}

                  {scanResult.status === "duplicate" && scanResult.participant && (
                    <div className="absolute inset-0 bg-navy-950/95 flex flex-col items-center justify-center p-8 text-center z-30 glow-shadow-warning animate-fade-in border border-yellow-500/20">
                      <div className="h-16 w-16 bg-yellow-500/10 border border-yellow-500/35 rounded-full flex items-center justify-center text-yellow-500 mb-4">
                        <AlertTriangle className="h-9 w-9 text-yellow-500" />
                      </div>
                      <span className="text-[10px] font-mono text-yellow-500 uppercase tracking-[0.2em] font-black bg-yellow-950 border border-yellow-500/30 px-3 py-1 rounded-md mb-2">
                        DUPLICATE CODE
                      </span>
                      <h2 className="text-xl md:text-2xl font-mono font-bold text-white tracking-tight mb-1">
                        {scanResult.participant.name}
                      </h2>
                      <p className="text-xs text-text-secondary font-mono mb-4">
                        ID: <span className="text-brand-accent">{scanResult.participant.row_id}</span>
                      </p>
                      <div className="p-3 bg-yellow-500/10 border border-yellow-500/20 rounded-xl text-yellow-400 text-xs font-mono mb-8 max-w-xs leading-relaxed">
                        {scanResult.message}
                      </div>

                      <Button variant="secondary" size="sm" onClick={() => void startScanner()} className="w-40 font-mono text-xs uppercase">
                        RESET VALIDATOR
                      </Button>
                    </div>
                  )}

                  {scanResult.status === "not_found" && (
                    <div className="absolute inset-0 bg-navy-950/95 flex flex-col items-center justify-center p-8 text-center z-30 glow-shadow-danger animate-fade-in border border-red-500/20">
                      <div className="h-16 w-16 bg-red-500/10 border border-red-500/35 rounded-full flex items-center justify-center text-red-500 mb-4">
                        <XCircle className="h-9 w-9" />
                      </div>
                      <span className="text-[10px] font-mono text-red-500 uppercase tracking-[0.2em] font-black bg-red-950 border border-red-500/30 px-3 py-1 rounded-md mb-2">
                        INVALID CREDENTIALS
                      </span>
                      <h2 className="text-lg font-mono font-bold text-white tracking-tight mb-3">
                        TICKET REJECTED
                      </h2>
                      <p className="text-xs text-red-400 max-w-xs mb-8 leading-relaxed font-mono font-bold uppercase tracking-wider">
                        {scanResult.message}
                      </p>

                      <Button variant="secondary" size="sm" onClick={() => void startScanner()} className="w-40 font-mono text-xs uppercase">
                        RESET SCANNER
                      </Button>
                    </div>
                  )}
                </Card>
              </div>

              {/* Right Box: Database search console */}
              <div className="lg:col-span-5 flex flex-col">
                <Card className="flex-1 flex flex-col min-h-[420px] bg-navy-950/60 border-white/5" heavy>
                  <h3 className="font-mono text-white text-sm font-bold uppercase tracking-widest flex items-center gap-2 mb-5">
                    <Search className="h-4.5 w-4.5 text-brand-accent" />
                    DATABASE CONSOLE
                  </h3>

                  <form onSubmit={handleSearch} className="flex gap-2 mb-4">
                    <div className="relative flex-1">
                      <input
                        type="text"
                        id="scanner-search-field"
                        placeholder="Input Ticket ID or Name"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full bg-navy-950/80 border border-white/10 rounded-lg px-4 py-2.5 text-xs text-white placeholder:text-text-muted focus:ring-1 focus:ring-brand-accent focus:outline-none"
                      />
                    </div>
                    <Button type="submit" size="sm" className="px-4 text-xs font-mono uppercase" isLoading={searchLoading}>
                      QUERY
                    </Button>
                  </form>

                  <div className="flex-1 overflow-y-auto max-h-[290px] flex flex-col gap-3 pr-1">
                    {searchResults.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-text-muted text-center py-10 gap-2">
                        <Terminal className="h-6 w-6 opacity-30 text-brand-primary" />
                        <p className="text-[10px] font-mono uppercase tracking-wider">Awaiting manual query inputs</p>
                      </div>
                    ) : (
                      searchResults.map((p) => (
                        <div
                          key={p.id}
                          className="p-3.5 bg-navy-900/40 border border-white/5 rounded-xl flex items-center justify-between text-xs hover:border-brand-primary/30 transition-all duration-200"
                        >
                          <div className="truncate max-w-[170px]">
                            <p className="font-bold text-white truncate">{p.name}</p>
                            <p className="text-[10px] font-mono text-text-secondary mt-1 tracking-wider">
                              TICKET: <span className="text-brand-accent font-bold">{p.row_id}</span>
                            </p>
                          </div>

                          {p.checkedIn ? (
                            <span className="text-[9px] font-mono font-bold text-yellow-400 bg-yellow-500/10 border border-yellow-500/20 px-2.5 py-1 rounded-md uppercase">
                              Checked-In
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="success"
                              disabled={manualCheckInLoading}
                              className="text-[10px] py-1.5 px-3 font-mono font-bold uppercase tracking-wider glow-shadow"
                              onClick={() => void confirmCheckIn(p, false)}
                            >
                              Verify
                            </Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </Card>
              </div>
            </div>
          )}

          <div className="text-center text-[10px] font-mono uppercase tracking-[0.12em] text-text-muted mt-6">
            Developed by{" "}
            <a
              href="https://www.dotfreelancer.in/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-primary font-bold hover:underline"
            >
              dotfreelancer.in
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
