import { PermissionsAndroid, Platform } from 'react-native';
import { privateStorage } from './private-storage';
import * as Location from 'expo-location';
import type { PreferencesPort, LocationPort } from '../ports/mobile';
export const preferencesAdapter: PreferencesPort = privateStorage.preferences;
export const locationAdapter: LocationPort = {
  async currentCoordinates(scope) {
    if (Platform.OS === 'android' && scope === 'approximate') {
      const permission = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('Location permission denied');
    } else if (scope !== 'location-button') {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw new Error('Location permission denied');
      if (Platform.OS === 'android' && permission.android?.accuracy !== 'fine') {
        throw new Error('Precise location permission required');
      }
    }
    const { coords } = await Location.getCurrentPositionAsync({ accuracy: scope === 'approximate' ? Location.Accuracy.Balanced : Location.Accuracy.High });
    return { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy };
  },
};
