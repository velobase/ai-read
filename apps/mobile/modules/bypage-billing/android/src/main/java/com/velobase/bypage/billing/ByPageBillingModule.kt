package com.velobase.bypage.billing

import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingFlowParams.ProductDetailsParams.SubscriptionProductReplacementParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private typealias Fields = Map<String, String>
private typealias FlowResult = Map<String, Any>

private data class Checkout(
  val request: Fields,
  val response: CompletableDeferred<FlowResult> = CompletableDeferred()
)
private data class Quote(val product: ProductDetails, val offer: String?, val fields: Fields)

private fun BillingResult.exception() = IllegalStateException("Play Billing $responseCode: $debugMessage")

private fun Purchase.receipt(): Fields? {
  if (purchaseState != Purchase.PurchaseState.PURCHASED || isSuspended) return null
  val token = accountIdentifiers?.obfuscatedAccountId ?: return null
  return mapOf(
    "productId" to (products.singleOrNull() ?: return null),
    "accountToken" to token,
    "purchaseToken" to purchaseToken
  )
}

private fun quote(product: ProductDetails, request: Fields): Quote? {
  val plan = request["basePlan"].orEmpty()
  val token: String?
  val price: String
  val micros: Long
  val currency: String
  if (request["period"] == "once") {
    val purchase = product.oneTimePurchaseOfferDetails ?: return null
    token = purchase.offerToken
    price = purchase.formattedPrice
    micros = purchase.priceAmountMicros
    currency = purchase.priceCurrencyCode
  } else {
    val offer = product.subscriptionOfferDetails?.singleOrNull {
      it.basePlanId == plan && it.offerId == null
    } ?: return null
    val phase = offer.pricingPhases.pricingPhaseList.singleOrNull() ?: return null
    val period = if (request["period"] == "year") "P1Y" else "P1M"
    if (phase.billingPeriod != period) return null
    token = offer.offerToken
    price = phase.formattedPrice
    micros = phase.priceAmountMicros
    currency = phase.priceCurrencyCode
  }
  if (micros <= 0L || price.isBlank()) return null
  return Quote(product, token, mapOf(
    "productId" to product.productId, "price" to price,
    "priceKey" to listOf(product.productId, plan, price, currency, micros).joinToString("|")
  ))
}

class ByPageBillingModule : Module() {
  private val connection = Mutex()
  private var billing: BillingClient? = null
  @Volatile private var checkout: Checkout? = null

  override fun definition() = ModuleDefinition {
    Name("ByPageBilling")
    Events("onStoreUpdate")

    AsyncFunction("products") Coroutine { queries: List<Map<String, String>> ->
      val client = connect()
      val offered = ArrayList<Fields>()
      for ((kind, items) in queries.groupBy { if (it["period"] == "once") ProductType.INAPP else ProductType.SUBS }) {
        for (batch in items.chunked(20)) {
          offered.addAll(prices(client, kind, batch).map { it.fields })
        }
      }
      offered
    }

    AsyncFunction("purchase") Coroutine { request: Map<String, String> ->
      purchase(request)
    }

    AsyncFunction("receipts") Coroutine { _: Boolean ->
      val client = connect()
      // Purchases remain discoverable until the server verifies, grants, then consumes
      // a one-time purchase or acknowledges the first subscription payment.
      val packs = owned(client, ProductType.INAPP)
      val plans = owned(client, ProductType.SUBS)
      (packs + plans).mapNotNull { it.receipt() }
    }

    OnDestroy {
      checkout?.response?.cancel()
      checkout = null
      billing?.endConnection()
      billing = null
    }
  }

  private suspend fun connect(): BillingClient = connection.withLock {
    val client = billing ?: BillingClient.newBuilder(
      appContext.reactContext ?: throw Exceptions.ReactContextLost()
    ).setListener { result, purchases -> updated(result, purchases.orEmpty()) }
      .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
      .enableAutoServiceReconnection()
      .build().also { billing = it }
    if (!client.isReady) {
      val ready = CompletableDeferred<Unit>()
      client.startConnection(object : BillingClientStateListener {
        override fun onBillingSetupFinished(result: BillingResult) {
          if (result.responseCode == BillingResponseCode.OK) ready.complete(Unit)
          else ready.completeExceptionally(result.exception())
        }
        override fun onBillingServiceDisconnected() {
          ready.completeExceptionally(IllegalStateException("Play Billing disconnected"))
        }
      })
      ready.await()
    }
    client
  }

  private suspend fun prices(client: BillingClient, kind: String, requests: List<Fields>): List<Quote> {
    val requested = requests.associateBy { it.getValue("productId") }
    val products = requested.keys.map { id ->
      QueryProductDetailsParams.Product.newBuilder().setProductId(id).setProductType(kind).build()
    }
    val params = QueryProductDetailsParams.newBuilder().setProductList(products).build()
    val answer = CompletableDeferred<List<ProductDetails>>()
    client.queryProductDetailsAsync(params) { result, response ->
      if (result.responseCode == BillingResponseCode.OK) answer.complete(response.productDetailsList)
      else answer.completeExceptionally(result.exception())
    }
    return answer.await().mapNotNull { product ->
      requested[product.productId]?.let { quote(product, it) }
    }
  }

  private suspend fun owned(client: BillingClient, kind: String): List<Purchase> {
    val answer = CompletableDeferred<List<Purchase>>()
    val params = QueryPurchasesParams.newBuilder().setProductType(kind).build()
    client.queryPurchasesAsync(params) { result, purchases ->
      if (result.responseCode == BillingResponseCode.OK) answer.complete(purchases)
      else answer.completeExceptionally(result.exception())
    }
    return answer.await()
  }

  private suspend fun purchase(request: Fields): FlowResult {
    val account = request.getValue("paymentId")
    require(UUID.fromString(account).toString() == account) { "account_changed" }
    val kind = if (request["period"] == "once") ProductType.INAPP else ProductType.SUBS
    val client = connect()
    val latest = prices(client, kind, listOf(request)).singleOrNull()
    check(latest != null && latest.fields["priceKey"] == request["priceKey"]) { "quote_changed" }
    val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(latest.product)
    latest.offer?.takeIf { it.isNotBlank() }?.let { product.setOfferToken(it) }
    val flow = BillingFlowParams.newBuilder().setObfuscatedAccountId(account)
    if (kind == ProductType.SUBS) {
      val existing = owned(client, kind).filter { it.purchaseState == Purchase.PurchaseState.PURCHASED }
      val old = request["oldProduct"].orEmpty()
      if (old.isNotEmpty() || existing.isNotEmpty()) {
        val prior = existing.singleOrNull()
        val accounts = request["linkedAccounts"].orEmpty().split(',').filter { it.isNotBlank() } + account
        check(prior != null && prior.products.singleOrNull() == old &&
          prior.accountIdentifiers?.obfuscatedAccountId in accounts) { "subscription_conflict" }
        val mode = if (request["mode"] == "deferred")
          SubscriptionProductReplacementParams.ReplacementMode.DEFERRED
        else SubscriptionProductReplacementParams.ReplacementMode.WITH_TIME_PRORATION
        product.setSubscriptionProductReplacementParams(SubscriptionProductReplacementParams.newBuilder()
          .setOldProductId(old).setReplacementMode(mode).build())
        flow.setSubscriptionUpdateParams(BillingFlowParams.SubscriptionUpdateParams.newBuilder()
          .setOldPurchaseToken(prior.purchaseToken).build())
      }
    }
    val params = flow.setProductDetailsParamsList(listOf(product.build())).build()
    val order = Checkout(request)
    return withContext(Dispatchers.Main.immediate) {
      check(checkout == null) { "checkout_busy" }
      checkout = order
      try {
        val result = client.launchBillingFlow(appContext.throwingActivity, params)
        when (result.responseCode) {
          BillingResponseCode.OK -> order.response.await()
          BillingResponseCode.USER_CANCELED -> mapOf("state" to "cancel")
          else -> throw result.exception()
        }
      } finally {
        checkout = null
      }
    }
  }

  private fun updated(result: BillingResult, purchases: List<Purchase>) {
    val active = checkout
    if (active == null) {
      if (result.responseCode == BillingResponseCode.OK) sendEvent("onStoreUpdate", emptyMap<String, Any>())
      return
    }
    val request = active.request
    val deferred = request["mode"] == "deferred"
    val owned = purchases.firstOrNull { p ->
      val account = p.accountIdentifiers?.obfuscatedAccountId.orEmpty()
      (account == request["paymentId"] && p.products.singleOrNull() == request["productId"]) ||
        (deferred && p.products.singleOrNull() == request["oldProduct"] && account.isNotEmpty() &&
          account in request["linkedAccounts"].orEmpty().split(','))
    }
    val receipt = owned?.receipt()
    when {
      result.responseCode == BillingResponseCode.USER_CANCELED ->
        active.response.complete(mapOf("state" to "cancel"))
      result.responseCode != BillingResponseCode.OK ->
        active.response.completeExceptionally(result.exception())
      owned == null && purchases.isNotEmpty() ->
        active.response.completeExceptionally(IllegalStateException("account_changed"))
      owned?.purchaseState == Purchase.PurchaseState.PENDING ->
        active.response.complete(mapOf("state" to "pending"))
      deferred -> active.response.complete(mapOf("state" to "scheduled"))
      receipt != null -> active.response.complete(mapOf("state" to "paid", "receipt" to receipt))
      else -> active.response.complete(mapOf("state" to "pending"))
    }
  }
}
