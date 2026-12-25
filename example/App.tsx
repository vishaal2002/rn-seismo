// An order app with performance problems planted on purpose. Each is marked
// PLANTED with what the analyzer should say about it.
import {createContext, memo, useCallback, useContext, useEffect, useState} from 'react';
import {Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {NavigationContainer, createNavigationContainerRef} from '@react-navigation/native';
import {createNativeStackNavigator, type NativeStackScreenProps} from '@react-navigation/native-stack';
import {Seismo, useScreenReady} from 'rn-seismo';

type Routes = {Orders: undefined; OrderDetail: {id: number}};
type Item = {id: number; title: string; qty: number; price: number};
type Order = {number: string; customerId: number; items: Item[]};

const API = `http://${Platform.OS === 'android' ? '10.0.2.2' : 'localhost'}:8791`;
const navigationRef = createNavigationContainerRef<Routes>();
const Stack = createNativeStackNavigator<Routes>();
const Currency = createContext({symbol: '$'});
Currency.displayName = 'Currency';

const get = async <T,>(path: string): Promise<T> => (await fetch(`${API}${path}`)).json() as Promise<T>;

function burn(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

// PLANTED: 90 ms of synchronous work that is not rendering. A freeze only a CPU profile can name.
function reconcileInventory(items: Item[]) {
  burn(90);
  return items.reduce((total, item) => total + item.qty * item.price, 0);
}

function OrdersScreen({navigation}: NativeStackScreenProps<Routes, 'Orders'>) {
  useScreenReady('Orders', true);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {[4102, 4103, 4107, 4110].map(id => (
        <OrderCard key={id} id={id} onOpen={() => navigation.navigate('OrderDetail', {id})} />
      ))}
    </ScrollView>
  );
}

function OrderCard({id, onOpen}: {id: number; onOpen: () => void}) {
  return (
    <Pressable testID={`order-${id}`} accessibilityLabel={`order-${id}`} onPress={onOpen} style={styles.card}>
      <Text style={styles.title}>SO-{id}</Text>
      <Text>60 parts</Text>
    </Pressable>
  );
}

// PLANTED: memo is defeated by the inline onToggle its parent passes. About 0.6 ms each, 60 of them.
const ItemRow = memo(function ItemRow({item, onToggle}: {item: Item; onToggle: (id: number) => void}) {
  burn(0.6);
  return (
    <Pressable onPress={() => onToggle(item.id)} style={styles.row}>
      <Text style={styles.grow}>{item.title}</Text>
      <Text>{item.qty} x </Text>
      <Price amount={item.price} />
    </Pressable>
  );
});

function Price({amount}: {amount: number}) {
  const {symbol} = useContext(Currency);
  return <Text>{symbol}{amount}</Text>;
}

// PLANTED: renders again on every keystroke with nothing changed. No memo.
function OrderSummary({order, total}: {order: Order; total: number}) {
  burn(9);
  return <Text style={styles.title}>{order.number}: {total}</Text>;
}

function OrderDetailScreen({route}: NativeStackScreenProps<Routes, 'OrderDetail'>) {
  const [order, setOrder] = useState<Order | null>(null);
  const [customer, setCustomer] = useState<{name: string} | null>(null);
  const [suggestions, setSuggestions] = useState<{titles: string[]} | null>(null);
  const [banner, setBanner] = useState<{text: string} | null>(null);
  const [total, setTotal] = useState(0);
  const [note, setNote] = useState('');

  useEffect(() => {
    const load = async () => {
      const loaded = await get<Order>(`/order/${route.params.id}`);
      setTotal(reconcileInventory(loaded.items));
      setOrder(loaded);
      setCustomer(await get(`/customer/${loaded.customerId}`));
      // PLANTED: waits for the customer but does not use it. Could start first.
      setSuggestions(await get('/suggestions'));
    };
    void load();
    // Not on the critical path: the screen is ready without it.
    void get<{text: string}>('/banner').then(setBanner);
  }, [route.params.id]);

  useScreenReady('OrderDetail', Boolean(order && customer && suggestions));

  const toggled = useCallback(() => undefined, []);
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <TextInput testID="note" accessibilityLabel="note" placeholder="Add a note" value={note} onChangeText={setNote} style={styles.input} />
      {banner ? <Text>{banner.text}</Text> : null}
      {customer ? <Text>{customer.name}</Text> : null}
      {order ? <OrderSummary order={order} total={total} /> : <Text>Loading order</Text>}
      {suggestions ? <Text>{suggestions.titles.join(', ')}</Text> : null}
      <View>{order?.items.map(item => <ItemRow key={item.id} item={item} onToggle={() => toggled()} />)}</View>
    </ScrollView>
  );
}

export default function App() {
  return (
    <Seismo navigation={navigationRef} config={{app: {name: 'Example', version: '1.0'}}}>
      <Currency.Provider value={{symbol: '$'}}>
        <NavigationContainer ref={navigationRef}>
          <Stack.Navigator>
            <Stack.Screen name="Orders" component={OrdersScreen} />
            <Stack.Screen name="OrderDetail" component={OrderDetailScreen} />
          </Stack.Navigator>
        </NavigationContainer>
      </Currency.Provider>
    </Seismo>
  );
}

const styles = StyleSheet.create({
  page: {padding: 16, gap: 10},
  card: {padding: 16, borderRadius: 8, backgroundColor: '#fff', gap: 4},
  title: {fontSize: 17, fontWeight: '600'},
  input: {borderWidth: 1, borderColor: '#999', borderRadius: 8, padding: 12},
  row: {flexDirection: 'row', paddingVertical: 8},
  grow: {flex: 1},
});
