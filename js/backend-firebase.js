// The only file that talks to Firebase. app.js uses these functions.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut as fbSignOut
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc, getDoc, setDoc, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

export const SERVER_TIME = () => serverTimestamp();

export function onAuth(callback) {
  return onAuthStateChanged(auth, (u) => callback(u ? { uid: u.uid, email: u.email, name: u.displayName || u.email } : null));
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    // Some phones block pop-ups; fall back to a full-page redirect.
    if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment')) {
      await signInWithRedirect(auth, provider);
    } else {
      throw err;
    }
  }
}

export const signOut = () => fbSignOut(auth);

export async function getRole(email) {
  try {
    const snap = await getDoc(doc(db, 'roles', email));
    return snap.exists() ? snap.data().role || null : null;
  } catch (err) {
    return null; // not on the approved list
  }
}

export function subscribe(name, callback, onError) {
  return onSnapshot(collection(db, name), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, onError);
}

export const add = (name, data) => addDoc(collection(db, name), data);
export const update = (name, id, data) => updateDoc(doc(db, name, id), data);
export const remove = (name, id) => deleteDoc(doc(db, name, id));

export async function getDocData(name, id) {
  const snap = await getDoc(doc(db, name, id));
  return snap.exists() ? snap.data() : null;
}
export const setDocData = (name, id, data) => setDoc(doc(db, name, id), data);
