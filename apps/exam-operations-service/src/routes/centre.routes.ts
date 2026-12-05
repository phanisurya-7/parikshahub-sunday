import { Router } from 'express';
import {
  createCentreController,
  listCentresController,
} from '../controllers/centre.controller';
import { requireAdmin } from '../middlewares/auth.middleware';

export const centreRouter = Router();

centreRouter.get('/', listCentresController);
centreRouter.post('/', requireAdmin, createCentreController);
