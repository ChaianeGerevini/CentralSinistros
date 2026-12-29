
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";

import {
  getFirestore,
  collection,
  addDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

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

export const db = getFirestore(app);

export async function salvarCadastro(dados) {
  try {
    const docRef = await addDoc(collection(db, "cadastros"), {
      ...dados,
      criadoEm: serverTimestamp()
    });

    return {
      sucesso: true,
      id: docRef.id
    };

  } catch (erro) {
    console.error("Erro ao salvar cadastro:", erro);

    return {
      sucesso: false,
      erro: erro.message
    };
  }
}