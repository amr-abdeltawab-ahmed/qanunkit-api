import { Router } from "express";
import * as controller from "./legal.controller.js";

export const legalRouter = Router();

legalRouter.get("/search", controller.search);
legalRouter.get("/filters", controller.filters);
legalRouter.get("/documents/:id", controller.getDocument);
legalRouter.get("/documents/:id/content", controller.getContent);
legalRouter.get("/documents/:id/pages/:page", controller.getPage);
legalRouter.get("/jobs/:jobId", controller.getJob);
