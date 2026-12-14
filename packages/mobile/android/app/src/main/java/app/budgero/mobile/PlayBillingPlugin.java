package app.budgero.mobile;

import android.content.Intent;
import android.net.Uri;
import androidx.annotation.NonNull;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClient.BillingResponseCode;
import com.android.billingclient.api.BillingClient.ProductType;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingFlowParams.ProductDetailsParams;
import com.android.billingclient.api.BillingFlowParams.ProductDetailsParams.SubscriptionProductReplacementParams;
import com.android.billingclient.api.BillingFlowParams.SubscriptionUpdateParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.ProductDetails.PricingPhase;
import com.android.billingclient.api.ProductDetails.SubscriptionOfferDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;

/**
 * Subscriptions through Google Play. The plugin shows Google's prices and
 * purchase sheet and hands the purchase token to the web app; the Budgero
 * server checks the token with Google and gives access.
 *
 * Nothing connects to Google Play until the web app asks for it.
 */
@CapacitorPlugin(name = "PlayBilling")
public class PlayBillingPlugin extends Plugin {

    private interface WithProduct {
        void run(ProductDetails product);
    }

    private BillingClient client;
    /** The purchase sheet that is open now; Google allows one at a time. */
    private PluginCall openPurchase;

    /** Plans of a subscription product with prices in the user's currency. */
    @PluginMethod
    public void getPlans(PluginCall call) {
        withProduct(call, product -> {
            JSArray plans = new JSArray();
            for (SubscriptionOfferDetails plan : offers(product)) {
                PricingPhase price = renewalPrice(plan);
                JSObject item = new JSObject();
                item.put("id", plan.getBasePlanId());
                item.put("priceMicros", price.getPriceAmountMicros());
                item.put("currency", price.getPriceCurrencyCode());
                item.put("priceFormatted", price.getFormattedPrice());
                item.put("period", price.getBillingPeriod());
                plans.put(item);
            }
            JSObject result = new JSObject();
            result.put("plans", plans);
            call.resolve(result);
        });
    }

    /**
     * Opens Google's purchase sheet for a plan. With `oldPurchaseToken` it
     * changes the plan of that subscription; unused time is credited.
     */
    @PluginMethod
    public void purchase(PluginCall call) {
        String planId = call.getString("planId", "");
        String accountId = call.getString("accountId", "");
        String oldToken = call.getString("oldPurchaseToken", "");
        if (planId.isEmpty() || accountId.isEmpty()) {
            call.reject("planId and accountId are required", "FAILED");
            return;
        }
        withProduct(call, product -> {
            SubscriptionOfferDetails plan = null;
            for (SubscriptionOfferDetails offer : offers(product)) {
                if (planId.equals(offer.getBasePlanId())) plan = offer;
            }
            if (plan == null) {
                call.reject("Plan not found: " + planId, "UNAVAILABLE");
                return;
            }
            // Left over from a page that was reloaded while the sheet was open.
            if (openPurchase != null) openPurchase.reject("Replaced by a newer purchase", "CANCELED");
            ProductDetailsParams.Builder item = ProductDetailsParams.newBuilder()
                .setProductDetails(product)
                .setOfferToken(plan.getOfferToken());
            BillingFlowParams.Builder flow = BillingFlowParams.newBuilder().setObfuscatedAccountId(accountId);
            if (!oldToken.isEmpty()) {
                item.setSubscriptionProductReplacementParams(
                    SubscriptionProductReplacementParams.newBuilder()
                        .setOldProductId(product.getProductId())
                        .setReplacementMode(SubscriptionProductReplacementParams.ReplacementMode.WITH_TIME_PRORATION)
                        .build()
                );
                flow.setSubscriptionUpdateParams(SubscriptionUpdateParams.newBuilder().setOldPurchaseToken(oldToken).build());
            }
            flow.setProductDetailsParamsList(List.of(item.build()));

            openPurchase = call;
            BillingResult launched = client.launchBillingFlow(getActivity(), flow.build());
            // Some devices also report a failed launch to the listener.
            if (launched.getResponseCode() != BillingResponseCode.OK && openPurchase == call) {
                openPurchase = null;
                reject(call, launched);
            }
        });
    }

    /** Subscriptions the phone's Google account has now, to restore access. */
    @PluginMethod
    public void getPurchases(PluginCall call) {
        connect(call, () ->
            client.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder().setProductType(ProductType.SUBS).build(),
                (result, purchases) -> {
                    if (result.getResponseCode() != BillingResponseCode.OK) {
                        reject(call, result);
                        return;
                    }
                    JSArray list = new JSArray();
                    for (Purchase purchase : purchases) list.put(describe(purchase));
                    JSObject response = new JSObject();
                    response.put("purchases", list);
                    call.resolve(response);
                }
            )
        );
    }

    /** Opens the Play store page where the user manages the subscription. */
    @PluginMethod
    public void openSubscriptions(PluginCall call) {
        Uri.Builder uri = Uri.parse("https://play.google.com/store/account/subscriptions").buildUpon();
        String productId = call.getString("productId", "");
        if (!productId.isEmpty()) {
            uri.appendQueryParameter("sku", productId).appendQueryParameter("package", getContext().getPackageName());
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, uri.build()));
            call.resolve();
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("Cannot open Google Play", "UNAVAILABLE");
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (client != null) client.endConnection();
        client = null;
        openPurchase = null;
    }

    private void onPurchasesUpdated(BillingResult result, List<Purchase> purchases) {
        PluginCall call = openPurchase;
        openPurchase = null;
        // No sheet open: a pending payment finished. The server hears about it
        // from Google, and the web app looks for purchases when it starts.
        if (call == null) return;
        if (result.getResponseCode() != BillingResponseCode.OK) {
            reject(call, result);
            return;
        }
        if (purchases == null || purchases.isEmpty()) {
            call.reject("Google Play returned no purchase", "FAILED");
            return;
        }
        call.resolve(describe(purchases.get(0)));
    }

    private static JSObject describe(Purchase purchase) {
        JSObject item = new JSObject();
        item.put("purchaseToken", purchase.getPurchaseToken());
        item.put("pending", purchase.getPurchaseState() == Purchase.PurchaseState.PENDING);
        JSArray products = new JSArray();
        for (String product : purchase.getProducts()) products.put(product);
        item.put("productIds", products);
        return item;
    }

    /** The base plans themselves, without special offers. */
    private static List<SubscriptionOfferDetails> offers(ProductDetails product) {
        List<SubscriptionOfferDetails> all = product.getSubscriptionOfferDetails();
        List<SubscriptionOfferDetails> plans = new java.util.ArrayList<>();
        if (all == null) return plans;
        for (SubscriptionOfferDetails offer : all) {
            if (offer.getOfferId() == null) plans.add(offer);
        }
        return plans;
    }

    private static PricingPhase renewalPrice(SubscriptionOfferDetails plan) {
        List<PricingPhase> phases = plan.getPricingPhases().getPricingPhaseList();
        return phases.get(phases.size() - 1);
    }

    private void withProduct(PluginCall call, WithProduct then) {
        String productId = call.getString("productId", "");
        if (productId.isEmpty()) {
            call.reject("productId is required", "FAILED");
            return;
        }
        QueryProductDetailsParams.Product wanted = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(productId)
            .setProductType(ProductType.SUBS)
            .build();
        connect(call, () ->
            client.queryProductDetailsAsync(
                QueryProductDetailsParams.newBuilder().setProductList(List.of(wanted)).build(),
                (result, details) -> {
                    if (result.getResponseCode() != BillingResponseCode.OK) {
                        reject(call, result);
                        return;
                    }
                    if (details.getProductDetailsList().isEmpty()) {
                        call.reject("Subscription is not on sale here", "UNAVAILABLE");
                        return;
                    }
                    ProductDetails product = details.getProductDetailsList().get(0);
                    getActivity().runOnUiThread(() -> {
                        if (client != null) then.run(product);
                    });
                }
            )
        );
    }

    /** Runs `then` on the main thread once Google Play is connected. */
    private void connect(PluginCall call, Runnable then) {
        getActivity().runOnUiThread(() -> {
            if (client == null) {
                client = BillingClient.newBuilder(getContext())
                    .setListener((result, purchases) ->
                        getActivity().runOnUiThread(() -> onPurchasesUpdated(result, purchases))
                    )
                    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                    .enableAutoServiceReconnection()
                    .build();
            }
            if (client.isReady()) {
                then.run();
                return;
            }
            client.startConnection(
                new BillingClientStateListener() {
                    private boolean answered;

                    @Override
                    public void onBillingSetupFinished(@NonNull BillingResult result) {
                        // Called again after every reconnect.
                        if (answered) return;
                        answered = true;
                        if (result.getResponseCode() == BillingResponseCode.OK) getActivity().runOnUiThread(then);
                        else reject(call, result);
                    }

                    @Override
                    public void onBillingServiceDisconnected() {}
                }
            );
        });
    }

    private static void reject(PluginCall call, BillingResult result) {
        String code;
        switch (result.getResponseCode()) {
            case BillingResponseCode.USER_CANCELED:
                code = "CANCELED";
                break;
            case BillingResponseCode.ITEM_ALREADY_OWNED:
                code = "ALREADY_OWNED";
                break;
            case BillingResponseCode.BILLING_UNAVAILABLE:
            case BillingResponseCode.FEATURE_NOT_SUPPORTED:
            case BillingResponseCode.ITEM_UNAVAILABLE:
                code = "UNAVAILABLE";
                break;
            default:
                code = "FAILED";
        }
        call.reject("Google Play: " + result.getResponseCode() + " " + result.getDebugMessage(), code);
    }
}
