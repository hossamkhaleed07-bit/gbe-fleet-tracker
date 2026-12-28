import { clients } from "../_shared/clients.js";
import { handler } from "./handler.js";

Deno.serve(handler(clients()));
