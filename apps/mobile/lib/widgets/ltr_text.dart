import 'package:flutter/material.dart';

/// Renders text data left-to-right even inside an RTL (Urdu) UI.
///
/// Per the wireframes note ("numbers and prices stay LTR"), prices, SKUs,
/// barcodes, phone numbers and IDs must keep their natural left-to-right
/// order when the rest of the screen is mirrored.
class LtrText extends StatelessWidget {
  const LtrText(
    this.data, {
    super.key,
    this.style,
    this.maxLines,
    this.overflow,
  });

  final String data;
  final TextStyle? style;
  final int? maxLines;
  final TextOverflow? overflow;

  @override
  Widget build(BuildContext context) {
    return Directionality(
      textDirection: TextDirection.ltr,
      child: Text(
        data,
        style: style,
        maxLines: maxLines,
        overflow: overflow,
      ),
    );
  }
}
