"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import {
  User,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { doc, getDoc, getDocFromCache } from "firebase/firestore";
import { auth, db } from "../lib/firebase";

export type AdminRole = "super-admin" | "admin" | "none";

export const SUPER_ADMIN_EMAIL = "hello@dotfreelancer.in";
const AUTH_HINT_KEY = "dotentry_auth_hint";

interface AuthContextType {
  user: User | null;
  role: AdminRole;
  loading: boolean;
  signingIn: boolean;
  authError: string;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  role: "none",
  loading: false,
  signingIn: false,
  authError: "",
  loginWithGoogle: async () => {},
  logout: async () => {},
  clearAuthError: () => {},
});

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<AdminRole>("none");
  // Start non-blocking unless a previous active session hint exists in localStorage
  const [loading, setLoading] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return Boolean(localStorage.getItem(AUTH_HINT_KEY));
    } catch {
      return false;
    }
  });
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    let active = true;

    // Never leave the admin screen stuck on a loading spinner if Firebase stalls
    const fallbackTimer = setTimeout(() => {
      if (active) setLoading(false);
    }, 3500);

    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (!active) return;

      if (currentUser && currentUser.email) {
        setUser(currentUser);
        const email = currentUser.email.toLowerCase();

        if (email === SUPER_ADMIN_EMAIL) {
          setRole("super-admin");
          setLoading(false);
          clearTimeout(fallbackTimer);
          try {
            localStorage.setItem(AUTH_HINT_KEY, email);
          } catch {
            // Ignore storage errors
          }
          return;
        }

        const docRef = doc(db, "admin_access", email);

        // Optimistic fast-path from Firestore local cache if available
        let resolvedFromCache = false;
        try {
          const cachedSnap = await getDocFromCache(docRef);
          if (active && cachedSnap.exists()) {
            setRole("admin");
            setLoading(false);
            clearTimeout(fallbackTimer);
            resolvedFromCache = true;
          }
        } catch {
          // Cache miss is expected on fresh sessions
        }

        try {
          const docSnap = await withTimeout(getDoc(docRef), 4500, "Admin privilege lookup");
          if (!active) return;
          if (docSnap.exists()) {
            setRole("admin");
            try {
              localStorage.setItem(AUTH_HINT_KEY, email);
            } catch {
              // Ignore storage errors
            }
          } else {
            setRole("none");
          }
        } catch (error) {
          console.error("Error checking admin privileges:", error);
          if (active && !resolvedFromCache) {
            setRole("none");
          }
        } finally {
          if (active) {
            setLoading(false);
            clearTimeout(fallbackTimer);
          }
        }
      } else {
        setUser(null);
        setRole("none");
        setLoading(false);
        clearTimeout(fallbackTimer);
        try {
          localStorage.removeItem(AUTH_HINT_KEY);
        } catch {
          // Ignore storage errors
        }
      }
    });

    return () => {
      active = false;
      clearTimeout(fallbackTimer);
      unsubscribe();
    };
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setAuthError("");
    setSigningIn(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
    } catch (error: unknown) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        // User intentionally closed the popup; no error banner needed
        return;
      }
      const message =
        error instanceof Error ? error.message : "Unknown authentication error";
      console.error("Google Sign-In failed:", error);
      setAuthError("Google Sign-In failed: " + message);
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError("");
    try {
      localStorage.removeItem(AUTH_HINT_KEY);
    } catch {
      // Ignore storage errors
    }
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(""), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        loading,
        signingIn,
        authError,
        loginWithGoogle,
        logout,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
