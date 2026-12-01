# خريطة API

> مولَّد آليًا بـ `pnpm map` — لا تعدّله يدويًا. المسار: apps/api/src/modules/<مجال>/<ميزة>

## classifieds
- **ads**: ads-pin.controller.ts, ads-pin.service.ts, ads-republish.controller.ts, ads-republish.service.ts, ads.cache.keys.ts, ads.controller.ts, ads.repository.ts, ads.routes.ts, ads.service.ts, ads.validation.ts, index.ts
- **categories**: categories.controller.ts, categories.repository.ts, categories.routes.ts, categories.service.ts, categories.validation.ts, index.ts
- **requests**: index.ts, requests.controller.ts, requests.repository.ts, requests.routes.ts, requests.service.ts, requests.validation.ts

## commerce
- **collections**: collections.controller.ts, collections.repository.ts, collections.routes.ts, collections.service.ts, collections.validation.ts, index.ts
- **customers**: customers.controller.ts, customers.repository.ts, customers.routes.ts, customers.service.ts, customers.validation.ts, index.ts
- **marketplace-orders**: index.ts, marketplace-orders.controller.ts, marketplace-orders.repository.ts, marketplace-orders.routes.ts, marketplace-orders.service.ts, marketplace-orders.validation.ts
- **product-categories**: index.ts, product-categories.controller.ts, product-categories.repository.ts, product-categories.routes.ts, product-categories.service.ts, product-categories.validation.ts
- **products**: index.ts, products-bulk.controller.ts, products-inventory-csv.ts, products-stock.controller.ts, products-stock.validation.ts, products.controller.ts, products.repository.ts, products.routes.ts, products.service.ts, products.validation.ts
- **promotions**: index.ts, promotions.controller.ts, promotions.repository.ts, promotions.routes.ts, promotions.service.ts, promotions.validation.ts
- **sales**: index.ts, installments.controller.ts, installments.routes.ts, installments.service.ts, installments.validation.ts, invoices.service.ts, public-stats.controller.ts, public-stats.routes.ts, sales-automation.service.ts, sales-insights.service.ts, sales-report-csv.ts, sales.controller.ts, sales.repository.ts, sales.routes.ts, sales.service.ts, sales.validation.ts
- **store-types**: index.ts, store-type-fields.controller.ts, store-type-fields.repository.ts, store-type-fields.routes.ts, store-type-fields.service.ts, store-type-fields.validation.ts, store-types.controller.ts, store-types.repository.ts, store-types.routes.ts, store-types.service.ts, store-types.validation.ts
- **stores**: index.ts, store-followers.repository.ts, store-members.controller.ts, store-members.repository.ts, store-members.service.ts, store-members.validation.ts, store-reviews.repository.ts, stores.controller.ts, stores.repository.ts, stores.routes.ts, stores.service.ts, stores.validation.ts

## discovery
- **home**: home-feed.cache.ts, home-feed.controller.ts, home-feed.service.ts, home.cache.keys.ts, home.cache.ts, home.controller.ts, home.routes.ts, home.service.ts, home.validation.ts, index.ts
- **recommendations**: index.ts, recommendations.cache.ts, recommendations.controller.ts, recommendations.repository.ts, recommendations.routes.ts, recommendations.service.ts, recommendations.validation.ts
- **search**: index.ts, search.controller.ts, search.facets.repository.ts, search.facets.types.ts, search.facets.validation.ts, search.repository.ts, search.routes.ts, search.service.ts, search.types.ts, search.validation.ts

## engagement
- **activity**: activity.buffer.ts, activity.controller.ts, activity.repository.ts, activity.routes.ts, activity.service.ts, activity.templates.ts, activity.validation.ts, index.ts
- **badges**: badges.constants.ts, badges.controller.ts, badges.routes.ts, badges.service.ts, badges.types.ts, badges.validation.ts, index.ts
- **conversations**: conversations.controller.ts, conversations.repository.ts, conversations.routes.ts, conversations.service.ts, conversations.validation.ts, index.ts
- **favorites**: favorite-lists.controller.ts, favorite-lists.service.ts, favorites.controller.ts, favorites.repository.ts, favorites.routes.ts, favorites.service.ts, favorites.validation.ts, index.ts
- **follows**: follows.controller.ts, follows.repository.ts, follows.routes.ts, follows.service.ts, follows.validation.ts, index.ts
- **notifications**: index.ts, notifications.controller.ts, notifications.repository.ts, notifications.routes.ts, notifications.service.ts, notifications.validation.ts
- **saved-searches**: index.ts, saved-searches.controller.ts, saved-searches.repository.ts, saved-searches.routes.ts, saved-searches.service.ts, saved-searches.validation.ts
- **stories**: index.ts, stories.controller.ts, stories.repository.ts, stories.routes.ts, stories.service.ts, stories.validation.ts

## identity
- **auth**: auth.controller.ts, auth.repository.ts, auth.routes.ts, auth.service.ts, auth.validation.ts, google.strategy.ts, index.ts
- **sellers**: index.ts, seller-response-time.service.ts, sellers-ranking.controller.ts, sellers-ranking.service.ts, sellers.controller.ts, sellers.repository.ts, sellers.routes.ts, sellers.service.ts, sellers.validation.ts
- **users**: index.ts, users.controller.ts, users.repository.ts, users.routes.ts, users.service.ts, users.validation.ts

## platform
- **admin**: admin.controller.ts, admin.routes.ts, admin.service.ts, admin.validation.ts, data-integrity.types.ts, index.ts
- **analytics**: analytics.buffer.ts, analytics.controller.ts, analytics.repository.ts, analytics.routes.ts, analytics.service.ts, analytics.validation.ts, index.ts
- **internal-go-worker**: index.ts, internal-go-worker.controller.ts, internal-go-worker.routes.ts, internal-go-worker.validation.ts
- **media**: index.ts, media.controller.ts, media.routes.ts
- **observability**: index.ts, observability.controller.ts, observability.routes.ts, observability.validation.ts
- **user-simulator**: index.ts, user-simulator.controller.ts, user-simulator.routes.ts, user-simulator.service.ts

## services
- **appointments**: appointments.controller.ts, appointments.repository.ts, appointments.routes.ts, appointments.service.ts, appointments.validation.ts, index.ts
- **service-categories**: index.ts, service-categories.controller.ts, service-categories.repository.ts, service-categories.routes.ts, service-categories.service.ts, service-categories.validation.ts
- **service-listings**: index.ts, service-listing-matches.service.ts, service-listings.controller.ts, service-listings.repository.ts, service-listings.routes.ts, service-listings.service.ts, service-listings.validation.ts
- **service-providers**: index.ts, service-providers.controller.ts, service-providers.repository.ts, service-providers.routes.ts, service-providers.service.ts, service-providers.validation.ts
- **service-requests**: index.ts, service-requests.controller.ts, service-requests.repository.ts, service-requests.routes.ts, service-requests.service.ts, service-requests.validation.ts
- **service-reviews**: index.ts, service-reviews.controller.ts, service-reviews.repository.ts, service-reviews.routes.ts, service-reviews.service.ts, service-reviews.validation.ts
- **service-types**: index.ts, service-types.controller.ts, service-types.repository.ts, service-types.routes.ts, service-types.service.ts, service-types.validation.ts

## trust
- **audit-logs**: audit-logs.controller.ts, audit-logs.repository.ts, audit-logs.routes.ts, audit-logs.service.ts, audit-logs.validation.ts, index.ts
- **blocked-users**: blocked-users.controller.ts, blocked-users.repository.ts, blocked-users.routes.ts, blocked-users.service.ts, blocked-users.validation.ts, index.ts
- **fraud**: fraud-monitor.service.ts, fraud-monitor.types.ts, fraud.controller.ts, fraud.repository.ts, fraud.routes.ts, fraud.service.ts, fraud.validation.ts, index.ts
- **reports**: index.ts, reports.controller.ts, reports.repository.ts, reports.routes.ts, reports.service.ts, reports.validation.ts

## shared
- **audit/**: auditLog.ts, sanitizeAuditDetails.ts
- **auth/**: authCookies.ts, deviceLabel.ts, googleProfile.types.ts, hash.ts, jwt.ts, requireUser.ts, roleHierarchy.ts, securityAlert.ts, tokenStore.ts
- **buffers/**: viewsBuffer.ts
- **cache/**: adminStatsCache.ts, cacheContract.ts, cacheInvalidationRegistry.ts, cacheKey.ts, cacheMetrics.ts, cachePolicy.ts, edgePurge.ts, publicListCache.ts, publicMutationTags.ts, referenceDataTtl.ts, swrCache.ts, ttlJitter.ts, unreadNotificationsCache.ts, userCache.ts, userProfileCache.ts, warmedListQueries.ts
- **constants/**: roles.ts, status.ts
- **db/**: prismaErrors.ts, prismaPoolConfig.ts, queryTimeout.ts
- **email/**: emailFallbackScheduler.ts, emailService.ts, notificationEmailFallback.ts
- **errors/**: AppError.ts, BadRequestError.ts, ConflictError.ts, errorCodes.ts, errorResponse.ts, ForbiddenError.ts, NotFoundError.ts, ServiceUnavailableError.ts, TooManyRequestsError.ts, UnauthorizedError.ts
- **go-worker/**: executeWithFallback.ts, fcmPush.ts, goWorkerConfig.ts, publishDurableNotifications.ts, requestJsonWithFallback.ts, requestJsonWithIdempotentFallback.ts, scheduledJobFallbacks.ts, streamCsvWithFallback.ts, transactionalJobFallback.ts
- **http/**: getClientIp.ts, messageCursor.ts, pagination.ts, queryHelpers.ts, readBatchRouter.ts
- **jobs/**: background.ts, backgroundTask.ts, bulkRunner.ts, distributedLease.ts, failedBackgroundTasks.ts
- **locks/**: adLock.ts, distributedSemaphore.ts, oauthLock.ts, providerScheduleLock.ts, refreshLock.ts, sellerLock.ts, serviceProviderLock.ts, storeLock.ts
- **media/**: cloudinaryHelpers.ts, cloudinaryMediaUrl.ts, directImageUpload.ts, directImageValidation.ts, entityImageOperations.ts, fileSignature.ts, messageFileSignature.ts, uploadImageBatch.ts
- **notifications/**: fcmDeviceTokensRepository.ts, fcmPushService.ts, notificationDispatcher.ts, notificationLifecycle.ts, pushService.ts, pushSubscriptionsRepository.ts, quietHours.ts, salesNotificationSchedule.ts
- **observability/**: capacityCheck.ts, dbQueryTelemetry.ts, healthCache.ts, logger.ts, metrics.ts, metricsRegistry.ts, monitoringState.ts, redisMemoryMonitor.ts
- **outbox/**: outbox.worker.ts
- **queue/**: notificationJobs.ts, notificationProcessors.ts, notificationQueue.ts
- **realtime/**: notificationStream.ts, presence.ts, replayBuffer.ts
- **redis/**: evalScript.ts
- **resilience/**: cacheGuard.ts, circuitBreaker.ts
- **search/**: searchCacheWhitelist.ts, searchQueryIntelligence.ts, searchTextMatch.ts
- **types/**: api-response.types.ts, express.d.ts, pagination.types.ts, serverless-http.d.ts
- **utils/**: asPlainObject.ts, marketTime.ts, paymentMethodSchema.ts, sleep.ts, slugify.ts, stockAvailability.ts, timingSafe.ts

## routes
- classifieds.routes.ts
- commerce.routes.ts
- discovery.routes.ts
- engagement.routes.ts
- identity.routes.ts
- index.ts
- platform.routes.ts
- services.routes.ts
- trust.routes.ts
