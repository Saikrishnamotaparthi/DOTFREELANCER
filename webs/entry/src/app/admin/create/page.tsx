"use client";

import React, { useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useRouter } from "next/navigation";
import { doc, collection, setDoc, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { generateEventPasskey } from "@/utils/passkey";
import {
  parseParticipantSpreadsheet,
  downloadSampleParticipantsXlsx,
} from "@/utils/spreadsheet";
import { ExcelRow } from "@/types";
import Link from "next/link";
import Logo from "@/components/ui/Logo";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Input from "@/components/ui/Input";
import { ArrowLeft, Upload, FileText, CheckCircle2, AlertCircle, Download } from "lucide-react";

export default function CreateEventPage() {
  const { user, role, loading } = useAuth();
  const router = useRouter();

  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [parsedData, setParsedData] = useState<ExcelRow[]>([]);
  const [duplicatesSkipped, setDuplicatesSkipped] = useState(0);
  const [errorMessage, setErrorMessage] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");

  React.useEffect(() => {
    if (!loading && (role === "none" || !user)) {
      router.replace("/admin");
    }
  }, [user, role, loading, router]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMessage("");
    setParsedData([]);
    setDuplicatesSkipped(0);
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) {
      setFile(null);
      return;
    }

    setFile(selectedFile);
    try {
      const result = await parseParticipantSpreadsheet(selectedFile);
      setParsedData(result.rows);
      setDuplicatesSkipped(result.duplicatesSkipped);
    } catch (err: unknown) {
      console.error(err);
      const message =
        err instanceof Error
          ? err.message
          : "Failed to read the spreadsheet. Verify file format.";
      setErrorMessage(message);
    }
  };

  const handleDownloadSample = async () => {
    try {
      await downloadSampleParticipantsXlsx();
    } catch (err) {
      console.error("Failed to generate sample Excel file:", err);
      setErrorMessage("Failed to generate sample spreadsheet.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !date || parsedData.length === 0 || !user) {
      setErrorMessage("Please fill in all details and upload a valid participant sheet.");
      return;
    }

    setIsSubmitting(true);
    setUploadProgress("Generating credentials...");
    setErrorMessage("");

    try {
      const { passKeySeries, accessCode } = generateEventPasskey();
      const eventsRef = collection(db, "events");
      const newEventDocRef = doc(eventsRef);
      const eventId = newEventDocRef.id;
      const totalParticipants = parsedData.length;

      // Create parent event document first (initially paused until upload completes) so no orphaned subcollections remain if interrupted
      setUploadProgress("Initializing event record...");
      await setDoc(newEventDocRef, {
        id: eventId,
        name: name.trim(),
        date,
        createdAt: Date.now(),
        createdBy: user.uid,
        passKeySeries,
        accessCode,
        participantsCount: totalParticipants,
        checkedInCount: 0,
        status: "paused",
      });

      // Upload participants in chunks of 500
      const chunkSize = 500;
      const totalChunks = Math.ceil(totalParticipants / chunkSize);

      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, totalParticipants);
        const chunk = parsedData.slice(start, end);

        setUploadProgress(`Uploading participants: Chunk ${i + 1} of ${totalChunks}...`);

        const batch = writeBatch(db);
        chunk.forEach((participant) => {
          const participantDocRef = doc(collection(db, "events", eventId, "participants"));
          batch.set(participantDocRef, {
            row_id: participant.row_id.toString(),
            name: participant.name,
            checkedIn: false,
            checkInTime: null,
            manualEntry: false,
          });
        });

        await batch.commit();
      }

      // Activate event once all participants are committed
      setUploadProgress("Activating event...");
      await setDoc(
        newEventDocRef,
        { status: "active" },
        { merge: true }
      );

      // Send admin logs notification email via authenticated endpoint
      try {
        const idToken = await user.getIdToken();
        await fetch("/api/email", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            type: "event_created",
            eventName: name.trim(),
            accessCode,
            participantsCount: totalParticipants,
          }),
        });
      } catch (emailErr) {
        console.warn("Failed to dispatch log email:", emailErr);
      }

      router.push("/admin");
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : "Unknown error";
      setErrorMessage("Database write transaction failed: " + message);
      setIsSubmitting(false);
    }
  };

  if (loading || !user || role === "none") {
    return null;
  }

  return (
    <div className="flex-1 w-full max-w-3xl mx-auto p-4 md:p-8 flex flex-col gap-6">
      <div className="flex items-center gap-2">
        <Link href="/admin" className="text-text-secondary hover:text-white flex items-center gap-1 text-sm font-semibold transition-colors">
          <ArrowLeft className="h-4 w-4" />
          Dashboard
        </Link>
      </div>

      <Card className="flex flex-col gap-6" heavy>
        <div className="flex items-center gap-4">
          <Logo size="sm" showText={false} />
          <div>
            <h1 className="text-2xl font-black text-white">Create New Event</h1>
            <p className="text-xs text-text-secondary mt-0.5">
              Add details and import your guest list in one step.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Input
              label="Event Name"
              placeholder="e.g. Annual Tech Summit"
              type="text"
              id="event-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              disabled={isSubmitting}
            />

            <Input
              label="Event Date"
              type="date"
              id="event-date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
              disabled={isSubmitting}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                Participant guest list (.xlsx / .csv)
              </label>
              <button
                type="button"
                onClick={() => void handleDownloadSample()}
                className="text-[10px] font-mono tracking-wider text-brand-accent hover:underline flex items-center gap-1 cursor-pointer bg-transparent border-none outline-none py-1"
              >
                <Download className="h-3 w-3" />
                Download Sample Excel
              </button>
            </div>

            <div className="relative group border-2 border-dashed border-white/10 hover:border-brand-primary/30 rounded-xl transition-all duration-300 bg-navy-950/40 hover:bg-navy-950/60 overflow-hidden min-h-[160px] flex flex-col items-center justify-center p-6 text-center cursor-pointer">
              <input
                type="file"
                accept=".xlsx, .csv"
                onChange={(e) => void handleFileChange(e)}
                disabled={isSubmitting}
                className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10"
              />

              <Upload className="h-8 w-8 text-brand-primary mb-3 group-hover:scale-110 transition-transform" />

              {file ? (
                <div className="flex flex-col items-center">
                  <span className="font-semibold text-white text-sm flex items-center gap-1.5">
                    <FileText className="h-4 w-4 text-brand-accent" />
                    {file.name}
                  </span>
                  <span className="text-xs text-brand-accent mt-1 font-mono">
                    Parsed {parsedData.length} valid participant records
                    {duplicatesSkipped > 0 ? ` (${duplicatesSkipped} duplicate IDs skipped)` : ""}
                  </span>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-semibold text-white">Click or drag Excel/CSV sheet to upload</p>
                  <p className="text-xs text-text-muted mt-1 max-w-sm mx-auto">
                    Guest list sheets must contain columns labeled <code className="text-brand-accent font-mono">row_id</code> (or ticket_id) and <code className="text-brand-accent font-mono">name</code>.
                  </p>
                </div>
              )}
            </div>
          </div>

          {errorMessage && (
            <div className="flex items-center gap-2 p-3 rounded-lg bg-red-950/40 border border-red-500/25 text-red-400 text-sm">
              <AlertCircle className="h-4.5 w-4.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {parsedData.length > 0 && !errorMessage && (
            <div className="flex items-center gap-2 p-3.5 rounded-lg bg-emerald-950/30 border border-emerald-500/20 text-emerald-400 text-sm font-medium">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400 animate-bounce" />
              <span>
                Success! Found <strong className="text-white font-mono">{parsedData.length}</strong> guests in the uploaded file. Ready to publish event.
              </span>
            </div>
          )}

          <div className="flex gap-3 justify-end border-t border-white/5 pt-6">
            <Link href="/admin">
              <Button type="button" variant="secondary" disabled={isSubmitting}>
                Cancel
              </Button>
            </Link>
            <Button
              type="submit"
              isLoading={isSubmitting}
              disabled={isSubmitting || parsedData.length === 0}
            >
              {isSubmitting ? uploadProgress : "Publish & Upload Event"}
            </Button>
          </div>
        </form>
      </Card>

      <div className="text-center text-[10px] font-mono uppercase tracking-[0.12em] text-text-muted mt-8">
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
  );
}
