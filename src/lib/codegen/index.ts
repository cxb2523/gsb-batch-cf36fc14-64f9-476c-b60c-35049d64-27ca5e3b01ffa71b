export {
  ARDUINO_DIGITAL_PINS,
  ARDUINO_PWM_PINS,
  ESP32_ADC1_PINS,
  PICO_ADC_PINS,
  type CodegenPlatform,
  type ControlSpec,
} from './shared.ts';

export {
  generateArduinoCode,
  generateArduinoPlotterCode,
  generateMicroPythonCode,
  generateSTM32Code,
} from './telemetry.ts';

export {
  escapeEsp32JsonBytes,
  generateEsp32WirelessRfCode,
} from './wirelessRf.ts';

export {
  generateArduinoAvrAllInOneCode,
  generateEsp32AllInOneCode,
  generateEsp8266AllInOneCode,
  generateMicroPythonAllInOneCode,
  generateStm32AllInOneCode,
} from './allInOne.ts';

export {
  generateVirtualShieldArduinoCode,
  generateVirtualShieldCode,
  generateVirtualShieldMicroPythonCode,
  generateVirtualShieldSTM32Code,
} from './virtualShield.ts';
