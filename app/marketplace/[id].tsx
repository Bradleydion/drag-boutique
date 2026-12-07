// app/marketplace/[id].tsx
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useStripe } from '@stripe/stripe-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '../../components/PrimaryButton';
import {
  buyListing,
  createListingPaymentIntent,
  CATEGORY_META,
  CONDITION_LABELS,
  getListing,
  getListingQuote,
  type ListingPriceBreakdown,
} from '../../lib/marketplaceStore';
import { getSession, isGuest } from '../../lib/authStore';
import { colors } from '../../src/theme/colors';
import { ReportBlockMenu } from '../../components/ReportBlockMenu';
import { ContactSheet } from '../../components/ContactSheet';
import { goBack } from '../../lib/nav';

export default function ListingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { width: screenWidth } = useWindowDimensions();
  const [photoIndex, setPhotoIndex] = useState(0);
  const listing = getListing(id);
  const { initPaymentSheet, presentPaymentSheet } = useStripe();
  const [buying, setBuying] = useState(false);
  const [justBought, setJustBought] = useState(false);
  const [quote, setQuote] = useState<ListingPriceBreakdown | null>(null);
  const [contactOpen, setContactOpen] = useState(false);

  // Priced, unsold listings: load the all-in price (item + service fee) up front.
  useEffect(() => {
    if (listing && listing.price > 0 && !listing.sold) {
      getListingQuote(listing.id).then(setQuote);
    }
  }, [listing?.id]);

  if (!listing) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: colors.textPrimary, fontSize: 18 }}>Listing not found.</Text>
      </SafeAreaView>
    );
  }

  const cat = CATEGORY_META[listing.category];

  function handleContact() {
    setContactOpen(true);
  }

  async function handleBuyNow() {
    if (isGuest()) {
      Alert.alert('Create an Account', 'You need an account to buy on Sequins.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Up', onPress: () => router.push('/auth') },
      ]);
      return;
    }

    setBuying(true);
    try {
      // 1. Create PaymentIntent via Edge Function (Stripe Connect destination
      //    charge: Sequins' service fee + the seller's payout, split automatically)
      //    The buyer pays item price + service fee; the seller gets the full item price.
      const paid = await createListingPaymentIntent(listing.id);
      const { clientSecret, paymentIntentId, platformFeePercent, platformFeeAmount } = paid;
      setQuote(paid);

      // 2. Initialise Stripe payment sheet
      const { error: initError } = await initPaymentSheet({
        merchantDisplayName: 'Sequins',
        paymentIntentClientSecret: clientSecret,
        defaultBillingDetails: {},
        appearance: {
          colors: {
            primary: colors.teal,
            background: colors.navy,
            componentBackground: colors.surface,
            componentBorder: colors.border,
            primaryText: colors.textPrimary,
            componentText: colors.textPrimary, // typed card number/expiry/CVC
            icon: colors.textSecondary,
            secondaryText: colors.textSecondary,
            placeholderText: colors.textMuted,
          },
        },
      });
      if (initError) throw new Error(initError.message);

      // 3. Present the sheet — buyer enters card details
      const { error: presentError } = await presentPaymentSheet();
      if (presentError) {
        if (presentError.code === 'Canceled') return; // user cancelled, not an error
        throw new Error(presentError.message);
      }

      // 4. Payment succeeded — record the sale
      await buyListing(listing.id, paymentIntentId, platformFeePercent, platformFeeAmount);
      setJustBought(true);

      Alert.alert(
        '🎉 Purchase complete!',
        `You paid $${paid.total.toFixed(2)} for "${listing.title}" ($${paid.itemPrice.toFixed(2)} + $${paid.serviceFee.toFixed(2)} service fee). Reach out to ${listing.sellerName} to arrange delivery or pickup.`,
        [{ text: 'Back to Marketplace', onPress: () => goBack('/(tabs)/marketplace') }],
      );
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not complete purchase. Please try again.');
    } finally {
      setBuying(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
      <Stack.Screen options={{
        title: cat.emoji + ' ' + cat.label,
        headerBackTitle: 'Back',
        headerStyle: { backgroundColor: colors.navy },
        headerTitleStyle: { color: colors.textPrimary },
        headerTintColor: colors.teal,
        headerRight: () => (
          <ReportBlockMenu
            targetType="listing"
            targetId={listing.id}
            targetLabel={listing.title}
            ownerId={listing.sellerId}
            ownerName={listing.sellerName}
            onHidden={() => goBack('/(tabs)/marketplace')}
          />
        ),
      }} />
      <ScrollView contentContainerStyle={{ paddingBottom: 48 }}>

        {/* Photos — swipe through when the seller added more than one */}
        <ScrollView
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={e => setPhotoIndex(Math.round(e.nativeEvent.contentOffset.x / screenWidth))}
        >
          {(listing.imageUrls.length ? listing.imageUrls : [undefined]).map((uri, i) => (
            <Image
              key={uri ?? i}
              source={uri ? { uri } : undefined}
              style={{ width: screenWidth, height: 280, backgroundColor: colors.surface }}
              resizeMode="cover"
            />
          ))}
        </ScrollView>
        {listing.imageUrls.length > 1 && (
          <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 8 }}>
            {listing.imageUrls.map((_, i) => (
              <View key={i} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: i === photoIndex ? colors.teal : colors.border }} />
            ))}
          </View>
        )}

        <View style={{ padding: 20 }}>

          {/* Title + price */}
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <Text style={{ color: colors.textPrimary, fontSize: 22, fontWeight: '900', flex: 1 }}>
              {listing.title}
            </Text>
            <Text style={{ color: colors.teal, fontSize: 22, fontWeight: '900' }}>
              {listing.price === 0 ? 'Quote' : `$${listing.price}`}
            </Text>
          </View>

          {/* Seller + badges row */}
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <Text style={{ color: colors.textSecondary, fontSize: 14 }}>
              by <Text style={{ color: colors.peach, fontWeight: '700' }}>{listing.sellerName}</Text>
            </Text>
            {listing.condition && (
              <View style={{ backgroundColor: colors.surface, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>{CONDITION_LABELS[listing.condition]}</Text>
              </View>
            )}
            {listing.type !== 'sale' && (
              <View style={{ backgroundColor: colors.peach + '33', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1, borderColor: colors.peach }}>
                <Text style={{ color: colors.peach, fontSize: 12, fontWeight: '700' }}>
                  {listing.type === 'commission' ? 'Commission' : 'Swap'}
                </Text>
              </View>
            )}
          </View>

          {/* Description */}
          <Text style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 24, marginTop: 16 }}>
            {listing.description}
          </Text>

          {/* Tags */}
          {listing.tags.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 14 }}>
              {listing.tags.map(tag => (
                <View key={tag} style={{ backgroundColor: colors.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>#{tag}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Delivery + location */}
          <View style={{ marginTop: 20, padding: 16, backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border, gap: 10 }}>
            {listing.location && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 16 }}>📍</Text>
                <Text style={{ color: colors.textSecondary }}>{listing.location}</Text>
              </View>
            )}
            {listing.shipsNationwide && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 16 }}>📦</Text>
                <Text style={{ color: colors.textSecondary }}>Ships nationwide</Text>
              </View>
            )}
            {listing.localPickup && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 16 }}>🤝</Text>
                <Text style={{ color: colors.textSecondary }}>Local pickup available</Text>
              </View>
            )}
          </View>

          {/* CTA */}
          <View style={{ marginTop: 24, gap: 12 }}>
            {listing.sold || justBought ? (
              <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 16, alignItems: 'center', borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>This item has sold.</Text>
              </View>
            ) : listing.price > 0 && listing.sellerId !== getSession()?.user?.id ? (
              <>
                {quote ? (
                  <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: colors.border }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ color: colors.textSecondary, fontSize: 13 }}>Item</Text>
                      <Text style={{ color: colors.textSecondary, fontSize: 13 }}>${quote.itemPrice.toFixed(2)}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                      <Text style={{ color: colors.textSecondary, fontSize: 13 }}>Sequins service fee</Text>
                      <Text style={{ color: colors.textSecondary, fontSize: 13 }}>${quote.serviceFee.toFixed(2)}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.border }}>
                      <Text style={{ color: colors.textPrimary, fontSize: 14, fontWeight: '800' }}>Total</Text>
                      <Text style={{ color: colors.textPrimary, fontSize: 14, fontWeight: '800' }}>${quote.total.toFixed(2)}</Text>
                    </View>
                  </View>
                ) : (
                  <Text style={{ color: colors.textMuted, fontSize: 13, textAlign: 'center' }}>
                    Plus a small Sequins service fee, shown before you pay.
                  </Text>
                )}
                <PrimaryButton
                  title={buying ? 'Opening payment…' : `Buy Now — $${(quote?.total ?? listing.price).toFixed(2)}`}
                  onPress={buying ? () => {} : handleBuyNow}
                />
                <Text style={{ color: colors.textMuted, fontSize: 12, textAlign: 'center', lineHeight: 18 }}>
                  100% of the item price goes to {listing.sellerName}. The service fee keeps Sequins running, covers all card processing, and isn’t refundable. Secure checkout by Stripe.
                </Text>
              </>
            ) : null}
            {listing.sellerId !== getSession()?.user?.id && (
              <PrimaryButton
                title={listing.type === 'commission' ? 'Request a Quote' : listing.type === 'swap' ? 'Propose a Swap' : 'Contact Seller'}
                variant={listing.price > 0 ? 'ghost' : undefined}
                onPress={handleContact}
              />
            )}
            <PrimaryButton
              title="Back to Marketplace"
              variant="ghost"
              onPress={() => goBack('/(tabs)/discover')}
            />
          </View>

        </View>
      </ScrollView>
      <ContactSheet
        visible={contactOpen}
        onClose={() => setContactOpen(false)}
        targetType="listing"
        targetId={listing.id}
        recipientName={listing.sellerName || 'the seller'}
        about={listing.title}
        title={listing.type === 'commission' ? `Request a quote from ${listing.sellerName}` : listing.type === 'swap' ? `Propose a swap to ${listing.sellerName}` : undefined}
        placeholder={listing.type === 'commission' ? 'What would you like made? Sizes, colors, timeline, budget…' : listing.type === 'swap' ? 'What would you like to swap?' : 'Ask about sizing, condition, pickup or shipping…'}
      />
    </SafeAreaView>
  );
}
