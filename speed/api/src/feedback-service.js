import * as local from './feedback.js';
import * as dist from './distributed-feedback.js';
export const distributedFeedbackEnabled = dist.distributedFeedbackEnabled;
export const feedbackEnabled = () => dist.distributedFeedbackEnabled() || local.localFeedbackEnabled();
export const feedbackSummary = id => dist.distributedFeedbackEnabled() ? dist.distributedSummary(id) : local.feedbackSummary(id);
export const personalFeedback = (user,id) => dist.distributedFeedbackEnabled() ? dist.distributedPersonal(user,id) : local.personalFeedback(user,id);
export const submitFeedback = (value,user) => dist.distributedFeedbackEnabled() ? dist.distributedSubmit(value,user) : local.submitFeedback(value,user);
