import { Router } from 'express';
import {
  devSimulatePaymentController,
  getPaymentByIdController,
  initiatePaymentController,
  listMyPaymentsController,
  simulateCallbackController,
} from '../controllers/payment.controller';
import { requireAuth } from '../middlewares/auth.middleware';

export const paymentRouter = Router();

// Candidate payment endpoints protected by JWT authentication
paymentRouter.post('/initiate', requireAuth, initiatePaymentController);
// Register /me before /:paymentId so "me" is never treated as a payment UUID
paymentRouter.get('/me', requireAuth, listMyPaymentsController);
paymentRouter.get('/:paymentId', requireAuth, getPaymentByIdController);

// Local development simulator trigger (disabled when NODE_ENV=production)
paymentRouter.post('/dev-simulate', requireAuth, devSimulatePaymentController);

// Simulated payment gateway callback verified by HMAC signature (x-payment-signature)
paymentRouter.post('/simulate-callback', simulateCallbackController);
