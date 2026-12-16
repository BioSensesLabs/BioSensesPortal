// The portal's own Firebase project ("biosensesportal"). It holds the users, roles and all app data.
// System data: users, roles, loginIndex, setup.  App data: everything under "apps/".
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth, setPersistence, browserSessionPersistence, signInWithEmailAndPassword, signOut,
    onAuthStateChanged, sendPasswordResetEmail, createUserWithEmailAndPassword,
    EmailAuthProvider, reauthenticateWithCredential, updatePassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getDatabase, ref, onValue, get, set, update, push, remove, runTransaction, serverTimestamp, off
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
    getStorage, ref as storageRef, uploadBytes, getDownloadURL, deleteObject
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

export const firebaseConfig = {
    apiKey: "AIzaSyBE0eB3VmAngf5TLIk96gEvjAPnEvSNQAs",
    authDomain: "biosensesportal.firebaseapp.com",
    databaseURL: "https://biosensesportal-default-rtdb.firebaseio.com",
    projectId: "biosensesportal",
    storageBucket: "biosensesportal.firebasestorage.app",
    messagingSenderId: "232262368794",
    appId: "1:232262368794:web:a8244f9d549f37e0799ba3",
    measurementId: "G-GZJFYF7CG9"
};

export const app = getApps().find(a => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Signed in for this browser tab until it is closed.
setPersistence(auth, browserSessionPersistence).catch(() => {});
export const db = getDatabase(app);
let _storage = null;
export function storage() {
    if (!_storage) {
        _storage = getStorage(app);
        _storage.maxUploadRetryTime = 20000;
        _storage.maxOperationRetryTime = 20000;
    }
    return _storage;
}

// A second app instance creates new sign-in accounts without signing the admin out .
export function creatorAuth() {
    const a = getApps().find(x => x.name === 'accountCreator') || initializeApp(firebaseConfig, 'accountCreator');
    return getAuth(a);
}

export const r = (path) => ref(db, path);

export {
    ref, onValue, get, set, update, push, remove, runTransaction, serverTimestamp, off,
    signInWithEmailAndPassword, signOut, onAuthStateChanged, sendPasswordResetEmail, createUserWithEmailAndPassword,
    EmailAuthProvider, reauthenticateWithCredential, updatePassword,
    storageRef, uploadBytes, getDownloadURL, deleteObject
};

// Root of all app data.
export const APPS_ROOT = 'apps';
export const appPath = (appKey, sub = '') => `${APPS_ROOT}/${appKey}${sub ? '/' + sub : ''}`;

// Live list subscription helper: returns an unsubscribe function.
export function watch(path, cb, onError) {
    return onValue(r(path), snap => cb(snap.val()), err => { console.error('watch', path, err); onError && onError(err); });
}

// Write many paths at once in chunks (Firebase limits one update to ~16 MB / large fan-outs).
export async function bulkUpdate(updates, chunk = 400, onProgress) {
    const keys = Object.keys(updates);
    for (let i = 0; i < keys.length; i += chunk) {
        const part = {};
        keys.slice(i, i + chunk).forEach(k => { part[k] = updates[k]; });
        await update(r('/'), part);
        onProgress && onProgress(Math.min(i + chunk, keys.length), keys.length);
    }
}
