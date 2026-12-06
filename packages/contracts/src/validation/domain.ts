import { z } from 'zod';
import {
  REQUEST_TYPES,
  REQUEST_STATUSES,
  REQUEST_OFFER_STATUSES,
  AD_STATUSES,
  AD_CONDITIONS,
  SERVICE_REQUEST_STATUSES,
  APPOINTMENT_STATUSES,
  MARKETPLACE_ORDER_STATUSES,
  REPORT_STATUSES,
  REPORT_REASONS,
  REPORT_TARGET_TYPES,
  STORE_MEMBER_STATUSES,
  STORE_MEMBER_ROLES,
  STORE_STATUSES,
  PROMOTION_STATUSES,
  PRODUCT_STATUSES,
  SALE_PAYMENT_STATUSES,
  INSTALLMENT_STATUSES,
  SERVICE_BUSINESS_TYPES,
  SERVICE_AVAILABILITIES,
  SERVICE_PRICING_TYPES,
  SERVICE_LISTING_STATUSES,
  SERVICE_LOCATION_TYPES,
  SELLER_VERIFICATION_STATUSES,
  STORE_PLANS,
  PRODUCT_AVAILABILITIES,
  DISCOUNT_TYPES,
  SALE_ENTITY_TYPES,
  SALE_TRANSFER_METHODS,
  RETURN_REASONS,
  FAVORITE_ENTITY_TYPES,
  STORE_FIELD_TYPES,
  STORE_FIELD_SCOPES,
  STORY_VISIBILITIES,
  FOLLOW_TARGET_TYPES,
  USER_ACTIVITY_TYPES,
  ACTIVITY_ENTITY_TYPES,
  FRAUD_SIGNAL_TYPES,
  SERVICE_TYPE_FIELD_TYPES,
  SERVICE_TYPE_FIELD_SCOPES,
  AUDIT_EVENT_TYPES,
  ANALYTICS_EVENT_TYPES,
  SALES_AUTOMATION_EVENT_TYPES,
  USER_ROLES,
  ASSIGNABLE_USER_ROLES,
} from '../domain';

export const userRoleSchema = z.enum(USER_ROLES);
export const assignableUserRoleSchema = z.enum(ASSIGNABLE_USER_ROLES);

/** Zod mirrors of the canonical enums in ../domain (kept zod-free there so constants can ship without zod). */
export const requestTypeSchema = z.enum(REQUEST_TYPES);
export const requestStatusSchema = z.enum(REQUEST_STATUSES);
export const requestOfferStatusSchema = z.enum(REQUEST_OFFER_STATUSES);
export const adStatusSchema = z.enum(AD_STATUSES);
export const adConditionSchema = z.enum(AD_CONDITIONS);
export const serviceRequestStatusSchema = z.enum(SERVICE_REQUEST_STATUSES);
export const appointmentStatusSchema = z.enum(APPOINTMENT_STATUSES);
export const marketplaceOrderStatusSchema = z.enum(MARKETPLACE_ORDER_STATUSES);
export const reportStatusSchema = z.enum(REPORT_STATUSES);
export const reportReasonSchema = z.enum(REPORT_REASONS);
export const reportTargetTypeSchema = z.enum(REPORT_TARGET_TYPES);
export const storeMemberStatusSchema = z.enum(STORE_MEMBER_STATUSES);
export const storeMemberRoleSchema = z.enum(STORE_MEMBER_ROLES);
export const storeStatusSchema = z.enum(STORE_STATUSES);
export const promotionStatusSchema = z.enum(PROMOTION_STATUSES);
export const productStatusSchema = z.enum(PRODUCT_STATUSES);
export const salePaymentStatusSchema = z.enum(SALE_PAYMENT_STATUSES);
export const installmentStatusSchema = z.enum(INSTALLMENT_STATUSES);
export const serviceBusinessTypeSchema = z.enum(SERVICE_BUSINESS_TYPES);
export const serviceAvailabilitySchema = z.enum(SERVICE_AVAILABILITIES);
export const servicePricingTypeSchema = z.enum(SERVICE_PRICING_TYPES);
export const serviceListingStatusSchema = z.enum(SERVICE_LISTING_STATUSES);
export const serviceLocationTypeSchema = z.enum(SERVICE_LOCATION_TYPES);
export const sellerVerificationStatusSchema = z.enum(SELLER_VERIFICATION_STATUSES);
export const storePlanSchema = z.enum(STORE_PLANS);
export const productAvailabilitySchema = z.enum(PRODUCT_AVAILABILITIES);
export const discountTypeSchema = z.enum(DISCOUNT_TYPES);
export const saleEntityTypeSchema = z.enum(SALE_ENTITY_TYPES);
export const saleTransferMethodSchema = z.enum(SALE_TRANSFER_METHODS);
export const returnReasonSchema = z.enum(RETURN_REASONS);
export const favoriteEntityTypeSchema = z.enum(FAVORITE_ENTITY_TYPES);
export const storeFieldTypeSchema = z.enum(STORE_FIELD_TYPES);
export const storeFieldScopeSchema = z.enum(STORE_FIELD_SCOPES);
export const storyVisibilitySchema = z.enum(STORY_VISIBILITIES);
export const followTargetTypeSchema = z.enum(FOLLOW_TARGET_TYPES);
export const userActivityTypeSchema = z.enum(USER_ACTIVITY_TYPES);
export const activityEntityTypeSchema = z.enum(ACTIVITY_ENTITY_TYPES);
export const fraudSignalTypeSchema = z.enum(FRAUD_SIGNAL_TYPES);
export const serviceTypeFieldTypeSchema = z.enum(SERVICE_TYPE_FIELD_TYPES);
export const serviceTypeFieldScopeSchema = z.enum(SERVICE_TYPE_FIELD_SCOPES);
export const auditEventTypeSchema = z.enum(AUDIT_EVENT_TYPES);
export const analyticsEventTypeSchema = z.enum(ANALYTICS_EVENT_TYPES);
export const salesAutomationEventTypeSchema = z.enum(SALES_AUTOMATION_EVENT_TYPES);
