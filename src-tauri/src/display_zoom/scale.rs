/// Full screen dimensions in logical points, plus physical dimensions when
/// the platform can determine them. Neither calculation uses backing pixels.
#[derive(Clone, Copy)]
pub(super) struct Display {
    pub logical: (f64, f64),
    pub millimeters: Option<(f64, f64)>,
    pub built_in: bool,
}

pub(super) const MAX_PERCENT: u16 = 135;
const STEP: u16 = 5;
const MIN_WINDOW: (f64, f64) = (920.0, 560.0);
const DEFAULT_REFERENCE: Display = Display {
    logical: (1512.0, 982.0),
    millimeters: Some((301.0, 196.0)),
    built_in: true,
};

fn physical_scale(display: Display, reference: Display) -> Option<f64> {
    let (width, height) = display.millimeters?;
    let (reference_width, reference_height) = reference.millimeters?;
    let diagonal = width.hypot(height);
    let reference_diagonal = reference_width.hypot(reference_height);
    if !diagonal.is_finite()
        || diagonal <= 0.0
        || !reference_diagonal.is_finite()
        || reference_diagonal <= 0.0
    {
        return None;
    }
    let density = display.logical.0.hypot(display.logical.1) / diagonal;
    let reference_density = reference.logical.0.hypot(reference.logical.1) / reference_diagonal;
    // Keep text physically legible at different point densities, with a gentle
    // allowance for the greater viewing distance typical of a larger screen.
    Some((density / reference_density) * (diagonal / reference_diagonal).cbrt())
}

pub(super) fn automatic_percent(
    display: Display,
    reference: Option<Display>,
    window: (f64, f64),
) -> u16 {
    if display.built_in {
        return 100;
    }
    let preferred =
        physical_scale(display, reference.unwrap_or(DEFAULT_REFERENCE)).unwrap_or_else(|| {
            let (width, height) = display.logical;
            (width * height / (1600.0 * 900.0)).powf(0.15)
        });
    let fit = (window.0 / MIN_WINDOW.0).min(window.1 / MIN_WINDOW.1);
    let step_count = |scale: f64| {
        (scale * 100.0 / f64::from(STEP))
            .clamp(f64::from(100 / STEP), f64::from(MAX_PERCENT / STEP))
    };
    step_count(preferred).round().min(step_count(fit).floor()) as u16 * STEP
}

#[cfg(test)]
mod tests {
    use super::*;

    fn external(logical: (f64, f64), millimeters: Option<(f64, f64)>) -> Display {
        Display {
            logical,
            millimeters,
            built_in: false,
        }
    }

    #[test]
    fn each_screen_uses_its_own_physical_size_and_logical_density() {
        let laptop = DEFAULT_REFERENCE;
        let window = (1320.0, 840.0);
        let qhd = external((2560.0, 1440.0), Some((529.0, 300.0)));
        let scaled_4k = external((2560.0, 1440.0), Some((598.0, 336.0)));
        let unscaled_4k = external((3840.0, 2160.0), scaled_4k.millimeters);
        let ultrawide = external((3440.0, 1440.0), Some((800.0, 335.0)));
        let portrait = external((1440.0, 2560.0), Some((300.0, 529.0)));
        assert_eq!(automatic_percent(laptop, None, window), 100);
        assert_eq!(automatic_percent(qhd, Some(laptop), window), 115);
        assert_eq!(automatic_percent(scaled_4k, Some(laptop), window), 105);
        assert_eq!(automatic_percent(unscaled_4k, Some(laptop), window), 135);
        assert_eq!(automatic_percent(ultrawide, Some(laptop), window), 115);
        assert_eq!(automatic_percent(portrait, Some(laptop), window), 115);
    }

    #[test]
    fn missing_physical_size_and_narrow_windows_have_bounded_zoom() {
        let large = external((3840.0, 2160.0), None);
        assert_eq!(automatic_percent(large, None, (1320.0, 840.0)), 130);
        assert_eq!(automatic_percent(large, None, (920.0, 560.0)), 100);
        assert_eq!(automatic_percent(large, None, (1100.0, 600.0)), 105);
        assert_eq!(
            automatic_percent(
                external((1920.0, 1080.0), Some((0.0, 0.0))),
                None,
                (1320.0, 840.0),
            ),
            105
        );
    }
}
