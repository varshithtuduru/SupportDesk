import React from "react";
import { createRoot } from "react-dom/client";
import SupportDeskClient from "../app/supportdesk-client";
import "../app/globals.css";
createRoot(document.getElementById("root")!).render(<SupportDeskClient />);
