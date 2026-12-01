# خريطة الواجهة (Next.js)

> مولَّد آليًا بـ `pnpm map` — لا تعدّله يدويًا. الصفحات = مجلدات تحتوي page.tsx؛ (group) لا تظهر في الرابط.

## الصفحات والمسارات
- .well-known/apple-app-site-association/route.ts
- .well-known/assetlinks.json/route.ts
- (admin)/admin/debug/warming/page.tsx
- (admin)/admin/page.tsx
- (auth)/forgot-password/page.tsx
- (auth)/login/page.tsx
- (auth)/register/page.tsx
- (auth)/reset-password/page.tsx
- (auth)/verify-email/page.tsx
- (protected)/account/customers/page.tsx
- (protected)/account/sales/[id]/receipt/page.tsx
- (protected)/account/sales/debts/page.tsx
- (protected)/account/sales/installments/page.tsx
- (protected)/account/sales/page.tsx
- (protected)/activity/page.tsx
- (protected)/ads/create/page.tsx
- (protected)/complete-profile/page.tsx
- (protected)/dashboard/page.tsx
- (protected)/favorites/page.tsx
- (protected)/following/page.tsx
- (protected)/messages/[id]/page.tsx
- (protected)/messages/page.tsx
- (protected)/my-ads/[id]/edit/page.tsx
- (protected)/my-services/[id]/edit/page.tsx
- (protected)/my-services/new/page.tsx
- (protected)/my-services/page.tsx
- (protected)/my-store/collections/[id]/page.tsx
- (protected)/my-store/followed/page.tsx
- (protected)/my-store/page.tsx
- (protected)/my-store/products/[id]/edit/page.tsx
- (protected)/my-store/products/new/page.tsx
- (protected)/notifications/page.tsx
- (protected)/orders/[id]/page.tsx
- (protected)/orders/page.tsx
- (protected)/requests/me/page.tsx
- (protected)/requests/new/page.tsx
- (protected)/requests/offers/page.tsx
- (protected)/saved-searches/page.tsx
- (protected)/service-requests/[id]/page.tsx
- (protected)/settings/page.tsx
- (protected)/stories/page.tsx
- (public)/about/page.tsx
- (public)/ads/[id]/page.tsx
- (public)/ads/page.tsx
- (public)/categories/[slug]/page.tsx
- (public)/categories/page.tsx
- (public)/contact/page.tsx
- (public)/for-you/page.tsx
- (public)/page.tsx
- (public)/privacy/page.tsx
- (public)/products/[id]/page.tsx
- (public)/products/page.tsx
- (public)/profile/[id]/followers/page.tsx
- (public)/profile/[id]/following/page.tsx
- (public)/profile/[id]/page.tsx
- (public)/promoted/page.tsx
- (public)/requests/[id]/page.tsx
- (public)/requests/page.tsx
- (public)/saved-payments/page.tsx
- (public)/search/page.tsx
- (public)/sellers/[id]/page.tsx
- (public)/sellers/ranking/page.tsx
- (public)/service-providers/[id]/page.tsx
- (public)/service-providers/page.tsx
- (public)/services/[id]/page.tsx
- (public)/services/page.tsx
- (public)/shared/page.tsx
- (public)/store/[slug]/stats/page.tsx
- (public)/stores/[id]/page.tsx
- (public)/stores/page.tsx
- (public)/suggestions/page.tsx
- (public)/terms/page.tsx
- (public)/trending/page.tsx
- api/admin/debug-toggle/route.ts
- api/admin/feature-flags/route.ts
- api/admin/gateway/registry/route.ts
- api/internal/cache/revalidate/route.ts
- api/public/feature-flags/route.ts
- api/v1/[...path]/route.ts
- favicon.ico/route.ts
- icon-192/route.tsx
- icon-512/route.tsx
- icon-512-maskable/route.tsx
- offline/page.tsx
- update/page.tsx

## components/
- **admin/** (66 ملف)
- **ads/** (33 ملف)
- **auth/** (12 ملف)
- **categories/** (2 ملف)
- **debug/** (4 ملف)
- **downloads/** (1 ملف)
- **favorites/** (4 ملف)
- **follows/** (3 ملف)
- **home/** (29 ملف)
- **layout/** (19 ملف)
- **messages/** (17 ملف)
- **navigation/** (1 ملف)
- **notifications/** (4 ملف)
- **offline/** (4 ملف)
- **orders/** (2 ملف)
- **payment/** (1 ملف)
- **payments/** (1 ملف)
- **profile/** (35 ملف)
- **promoted/** (1 ملف)
- **pwa/** (10 ملف)
- **recommendations/** (3 ملف)
- **requests/** (11 ملف)
- **sales/** (27 ملف)
- **search/** (16 ملف)
- **sellers/** (8 ملف)
- **services/** (44 ملف)
- **settings/** (7 ملف)
- **shared/** (122 ملف)
- **stores/** (55 ملف)
- **stories/** (3 ملف)
- **suggestions/** (1 ملف)
- **ui/** (13 ملف)

## hooks/
- **mutations/** (35 ملف)
- **queries/** (54 ملف)
- **ui/** (2 ملف)
- ملفات: useAuthRestoreRetry.ts, useBrowseCity.ts, useClampedPage.ts, useConnectivitySuspect.ts, useFormDraft.ts, useFormDraftAttachments.ts, useIsNativeApp.ts, useIsSelf.ts, useLocationResolver.ts, useMounted.ts, useNavigationUsage.ts, useNetworkPolicy.ts, useNotificationStream.ts, useObjectUrl.ts, useOnlineStatus.ts, useOwnedListPage.ts, useOwnershipGuard.ts, usePendingDraftsCount.ts, usePublicFeatureFlag.ts, useQueuedRequestCount.ts, useResettableDialog.ts, useScrollDirection.ts, useScrollRestore.ts, useServiceProvidersDirectory.ts, useSilentCoordinates.ts, useStickyCtaVisible.ts, useUnifiedFilters.ts, useUnsavedChangesWarning.ts, useVisualViewportHeight.ts

## lib/
- **cache/** (5 ملف)
- **capacitor/** (8 ملف)
- **i18n/** (4 ملف)
- **runtime/** (7 ملف)
- **sales-offline/** (2 ملف)
- **server/** (3 ملف)
- **vendor/** (2 ملف)
- ملفات: activityHubTabs.ts, adminDeveloperToolsSetting.ts, adminHubTabs.ts, adminRouteFetch.ts, adStatus.ts, analytics.ts, analyticsConsent.ts, apiPagination.ts, appBadge.ts, appointmentStatus.ts, arabicNormalize.ts, authCleanup.ts, authCleanupStores.ts, authRestoreError.ts, authSessionBroadcast.ts, authSessionHint.ts, backgroundTask.ts, browse-routes.ts, browseCity.ts, browseFilters.ts, browserStorage.ts, browseSearchParams.ts, buildVersionCheck.ts, cache-policy.json, cachePolicy.ts, cacheVersion.ts, cardDensity.ts, catalogIdb.ts, categoryItems.ts, cloudinary.ts, conflictClassifier.ts, conflictResolver.ts, connectionQuality.ts, constants.ts, contactLinks.ts, conversationMediaStore.ts, cookies.ts, copyToClipboard.ts, csrf.ts, dataSaver.ts, deviceErrorMonitor.ts, distance.ts, downloadStorage.ts, edgeProxy.ts, env.ts, errorCodes.ts, errorParser.ts, errorPolicy.ts, errorReporter.ts, errorReporterUrl.ts, featureFlags.ts, fetchClient.ts, fetchTimeout.ts, fileArrayBuffer.ts, filterAnalytics.ts, filterSavedSearch.ts, filterUrl.ts, formatters.ts, forYouFeed.ts, geo.ts, globalErrorHandlers.ts, homeDedupe.ts, hubTabs.ts, imageCompressWorkerClient.ts, imageLoader.ts, imageOffline.ts, imageOfflineHelpers.ts, isNetworkLikeFailure.ts, listLimits.ts, loadingCopy.ts, localStore.ts, messageUtils.ts, monitoringMetrics.ts, mutationFeedback.ts, myServicesHubTabs.ts, myServicesWorkspace.ts, myStoreHubTabs.ts, navigation.ts, networkCachePolicy.ts, networkErrors.ts, networkLifecycle.ts, networkObservability.ts, networkPolicy.ts, networkRequestMonitor.ts, notificationMeta.ts, notificationsCache.ts, offlineActivityLog.ts, offlineAdDrafts.ts, offlineAdDraftSync.ts, offlineAppointmentDrafts.ts, offlineAutoRead.ts, offlineBrowseSnapshots.ts, offlineCacheEnvelope.ts, offlineCacheInvalidation.ts, offlineCachePolicy.ts, offlineCoreBundle.ts, offlineDraftPublisher.ts, offlineDraftResume.ts, offlineError.ts, offlineFavoriteIntents.ts, offlineFreshness.ts, offlineHubPrefs.ts, offlineHubTabs.ts, offlineJsonCache.ts, offlineListCache.ts, offlineMessagesQueue.ts, offlineMessagesStore.ts, offlineMutationPolicy.ts, offlineNavigationFallback.ts, offlineOperationId.ts, offlinePublishFeedback.ts, offlineQueryCache.ts, offlineQueryCacheMarker.ts, offlineQueue.ts, offlineQueueEvents.ts, offlineRouteShells.ts, offlineSavedEntities.ts, offlineSearchIndex.ts, offlineSelfWarm.ts, offlineShellStatus.ts, offlineStoragePersist.ts, offlineStoragePressure.ts, offlineUserScope.ts, offlineVisitedAds.ts, offlineVisitedProducts.ts, offlineVisitedPublicEntities.ts, offlineWarmingAbort.ts, offlineWarmingCoordinator.ts, offlineWarmingDebug.ts, offlineWarmingPipeline.ts, offlineWarmingPlanner.ts, offlineWarmingReport.ts, offlineWarmingScheduler.ts, offlineWarmingState.ts, offlineWarmingUserData.ts, openExternal.ts, passwordValidation.ts, paymentStorage.ts, pendingServerLogout.ts, polling.ts, prefetch.ts, prefetchOnIntent.ts, progressiveRadius.ts, publicFeatureFlags.ts, publishAttemptFingerprint.ts, pwa.ts, queryCancellation.ts, queryClient.ts, queryInvalidation.ts, queryKeys.ts, recentSearches.ts, reconcileImages.ts, requestFormValidation.ts, requestStatus.ts, retryPolicy.ts, salesHubTabs.ts, sameOriginApi.ts, sellerRanking.ts, sendConversationMessage.ts, seo.ts, serialMutationQueue.ts, serverApiAdapter.ts, serviceAvailability.ts, serviceRequestStatus.ts, sessionRedirect.ts, sessionRequestRegistry.ts, settingsHubTabs.ts, shareQr.ts, storageStats.ts, storePaymentMethods.ts, storeStatus.ts, storyBackgrounds.ts, structuredData.ts, swReady.ts, swStaleActivation.ts, swTokenSync.ts, typingStore.ts, uploadTimeout.ts, urlWithParams.ts, useDataSaver.ts, useOfflineListSeed.ts, userActiveStatus.ts, utils.ts, warmingBroadcast.ts, warmingBudget.ts, warmingEngine.ts, warmingManifest.ts, warmingPreferences.ts, warmingPriorityQueue.ts, warmingProgress.ts, warmingQueryContract.ts, warmingRegistry.ts, warmingRuntimeBudget.ts, warmingTelemetry.ts, whatsapp.ts

## store/
- ملفات: auth.store.ts, ui.store.ts

## providers/
- ملفات: AppProviders.tsx, AuthHydrationProvider.tsx, ThemeProvider.tsx

## api/
- ملفات: activity.api.ts, admin.api.ts, ads-republish.api.ts, ads.api.ts, analytics.api.ts, appointments.api.ts, auth.api.ts, badges.api.ts, blocked-users.api.ts, categories.api.ts, client.ts, collections.api.ts, conversations.api.ts, customers.api.ts, direct-upload.ts, favorite-lists.api.ts, favorites.api.ts, follows.api.ts, home-feed.api.ts, home.api.ts, installments.api.ts, marketplaceOrders.api.ts, media.api.ts, notifications.api.ts, product-categories.api.ts, products-stock.api.ts, products.api.ts, promotions.api.ts, recommendations.api.ts, reports.api.ts, requestConfig.ts, requests.api.ts, sales.api.ts, savedSearches.api.ts, search.api.ts, search.facets.api.ts, sellers.api.ts, service-categories.api.ts, service-listings.api.ts, service-providers.api.ts, service-requests.api.ts, service-reviews.api.ts, service-types.api.ts, store-members.api.ts, store-types.api.ts, stores.api.ts, stories.api.ts, users.api.ts
