import "@tanstack/react-start/client-only";
import { useEffect } from "react";
import App from "./shell/App";
import { recoverFonts } from "./fonts";

export default function Game() {
  useEffect(() => {
    void recoverFonts();
  }, []);
  return <App />;
}
