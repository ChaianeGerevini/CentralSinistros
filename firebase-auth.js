
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js";

import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js";

import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBWgJWmP0uCzXB3Tq0OW3P9f1hUwxVBjC4",
  authDomain: "central-sinistros.firebaseapp.com",
  projectId: "central-sinistros",
  storageBucket: "central-sinistros.firebasestorage.app",
  messagingSenderId: "113543140438",
  appId: "1:113543140438:web:9bc99b90d7309a416bd7f7",
  measurementId: "G-E1XW3JS7PT"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const provider = new GoogleAuthProvider();

provider.setCustomParameters({
  prompt: "select_account"
});

window.centralFirebase = {
  app,
  auth,
  db,
  provider,

  signIn: async () => {
    await setPersistence(auth, browserLocalPersistence);
    return signInWithPopup(auth, provider);
  },

  signOut: () => signOut(auth),

  onAuthStateChanged: (callback) =>
    onAuthStateChanged(auth, callback),

  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
};

console.log("Firebase da Central de Sinistros inicializado.");
